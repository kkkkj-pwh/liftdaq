/**
 * Pure market calculation engine for Liftdaq.
 *
 * Transforms normalized Hevy workouts and exercise template muscle mappings
 * into 8 equity-style muscle group indices using weekly Mon-Sun UTC buckets.
 * Zero network I/O, zero dependencies, deterministic given `now`.
 */

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const MAX_WEEKS = 26;
const MIN_WEEKS = 4;
const MAX_ALERTS = 6;

export const TICKERS = [
  {
    symbol: "$CHEST",
    slug: "CHEST",
    name: "Pectoral Compound Index",
    sector: "PUSH / BLUE CHIP",
    muscles: ["chest"],
  },
  {
    symbol: "$BACK",
    slug: "BACK",
    name: "Posterior Chain & Lat Index",
    sector: "PULL / INDUSTRIAL",
    muscles: ["lats", "upper_back", "traps", "lower_back", "full_body"],
  },
  {
    symbol: "$LEGS",
    slug: "LEGS",
    name: "Quadriceps & Glute Index",
    sector: "LOWER / HIGH BETA",
    muscles: ["quadriceps", "hamstrings", "glutes", "abductors", "adductors"],
  },
  {
    symbol: "$CALVES",
    slug: "CALVES",
    name: "Gastrocnemius Equity Trust",
    sector: "LOWER / MICRO-CAP",
    muscles: ["calves"],
  },
  {
    symbol: "$ARMS",
    slug: "ARMS",
    name: "Biceps & Triceps Isolation",
    sector: "ACCESSORY / CYCLICAL",
    muscles: ["biceps", "triceps", "forearms"],
  },
  {
    symbol: "$SHOULDERS",
    slug: "SHOULDERS",
    name: "Deltoid & Overhead Press",
    sector: "PUSH / DEFENSIVE",
    muscles: ["shoulders", "neck"],
  },
  {
    symbol: "$CORE",
    slug: "CORE",
    name: "Abdominal Stability Bond",
    sector: "TRUNK / UTILITY",
    muscles: ["abdominals"],
  },
  {
    symbol: "$CARDIO",
    slug: "CARDIO",
    name: "Aerobic Capacity ETF",
    sector: "ENDURANCE / TREASURY",
    muscles: ["cardio"],
  },
];

export const MUSCLE_TO_SYMBOL = Object.freeze(
  TICKERS.reduce((acc, ticker) => {
    for (const muscle of ticker.muscles) {
      acc[muscle] = ticker.symbol;
    }
    return acc;
  }, {}),
);

const TICKER_BY_SLUG = new Map(TICKERS.map((t) => [t.slug.toLowerCase(), t]));

/**
 * Looks up ticker config from a URL symbol segment (case-insensitive,
 * optional leading `$`).
 */
export function findTickerBySymbol(rawSymbol) {
  if (typeof rawSymbol !== "string") return null;
  let cleaned = rawSymbol.trim();
  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {
    // Keep raw value if malformed URI component.
  }
  cleaned = cleaned.replace(/^\$+/, "").toLowerCase();
  return TICKER_BY_SLUG.get(cleaned) || null;
}

function round2(n) {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function finitePos(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function parseTimestamp(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/**
 * Returns the UTC timestamp (ms) for Monday 00:00:00.000Z of the week
 * containing `ms`.
 */
export function startOfWeekUtc(ms) {
  const d = new Date(ms);
  const utcDay = d.getUTCDay(); // 0=Sun, 1=Mon, ... 6=Sat
  const offsetDays = (utcDay + 6) % 7; // Mon->0, Tue->1, ..., Sun->6
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - offsetDays);
}

function isoDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function lookupMuscle(templateMuscleById, templateId) {
  if (!templateId || !templateMuscleById) return null;
  if (templateMuscleById instanceof Map) {
    return templateMuscleById.get(templateId) ?? null;
  }
  if (typeof templateMuscleById === "object") {
    return templateMuscleById[templateId] ?? null;
  }
  return null;
}

function pctChange(current, previous) {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) {
    return 0;
  }
  return round2(((current - previous) / previous) * 100);
}

const SEVERITY_RANK = {
  alert: 0,
  warn: 1,
  info: 2,
};

function buildAlertsForTicker(ticker, ctx) {
  const {
    series,
    firstActiveIdx,
    currentWeekSets,
    prev4wkAvgSets,
    currentWeekTonnage,
    maxPriorWeekTonnage,
    listedWeeks,
    trailing4AllActive,
    mondaySets,
    totalSets,
  } = ctx;

  const alerts = [];
  const sym = ticker.symbol;

  if (ticker.status === "DELISTED") {
    alerts.push({
      symbol: sym,
      severity: "alert",
      text: `${sym}: ${ticker.lastTradedDaysAgo} days of zero volume. Delisted pending signs of life.`,
    });
  } else if (ticker.status === "DELISTING WARNING") {
    alerts.push({
      symbol: sym,
      severity: "warn",
      text: `${sym}: ${ticker.lastTradedDaysAgo} days of zero volume. Delisting warning issued.`,
    });
  }

  if (ticker.status === "NEVER LISTED") {
    if (sym === "$CALVES") {
      alerts.push({
        symbol: sym,
        severity: "info",
        text: "$CALVES: Never listed. Underwriters declined to price an imaginary asset.",
      });
    } else if (sym === "$CARDIO") {
      alerts.push({
        symbol: sym,
        severity: "info",
        text: "$CARDIO: Never listed. Prospectus mentions 'next week' for the fourth consecutive quarter.",
      });
    } else {
      alerts.push({
        symbol: sym,
        severity: "info",
        text: `${sym}: Never listed. Zero non-warmup volume recorded to date.`,
      });
    }
  }

  if (firstActiveIdx !== -1 && ticker.change4wPct <= -25) {
    alerts.push({
      symbol: sym,
      severity: "alert",
      text: `${sym}: Down ${Math.abs(ticker.change4wPct).toFixed(1)}% over 4 weeks. Analysts cite chronic avoidance.`,
    });
  }

  if (firstActiveIdx === series.length - 1 && currentWeekSets > 0) {
    alerts.push({
      symbol: sym,
      severity: "info",
      text: `${sym}: IPO debut complete. Initial allocation priced at ${ticker.price.toFixed(2)}.`,
    });
  }

  if (ticker.allTimeHigh && firstActiveIdx !== series.length - 1) {
    alerts.push({
      symbol: sym,
      severity: "info",
      text: `${sym}: All-time high at ${ticker.price.toFixed(2)}. Progressive overload guidance raised.`,
    });
  }

  if (currentWeekSets >= 6 && prev4wkAvgSets > 0 && currentWeekSets >= prev4wkAvgSets * 1.5) {
    const ratioPct = Math.round((currentWeekSets / prev4wkAvgSets) * 100);
    alerts.push({
      symbol: sym,
      severity: "warn",
      text: `${sym}: Volume surge — ${currentWeekSets} sets (${ratioPct}% of trailing 4W average).`,
    });
  }

  if (listedWeeks >= 2 && currentWeekTonnage > 0 && currentWeekTonnage > maxPriorWeekTonnage) {
    alerts.push({
      symbol: sym,
      severity: "info",
      text: `${sym}: Record weekly tonnage of ${Math.round(currentWeekTonnage).toLocaleString("en-US")} kg.`,
    });
  }

  if (sym === "$CHEST" && totalSets >= 4 && mondaySets / totalSets >= 0.5) {
    const share = Math.round((mondaySets / totalSets) * 100);
    alerts.push({
      symbol: sym,
      severity: "info",
      text: `$CHEST: ${share}% of sets occur on Mondays. Concentration risk flagged.`,
    });
  }

  if (trailing4AllActive && series.length >= 4) {
    alerts.push({
      symbol: sym,
      severity: "info",
      text: `${sym}: Consistency dividend declared after 4 consecutive active weeks.`,
    });
  }

  return alerts;
}

/**
 * Computes the Liftdaq market snapshot from workouts and template mappings.
 *
 * @param {{
 *   workouts?: Array<any>,
 *   templateMuscleById?: Record<string, string> | Map<string, string>,
 *   now?: number | string | Date,
 *   mode?: "live" | "demo",
 *   totalWorkoutCount?: number,
 *   truncated?: boolean,
 * }} [options]
 */
export function buildMarket({
  workouts = [],
  templateMuscleById = {},
  now = Date.now(),
  mode = "live",
  totalWorkoutCount,
  truncated = false,
} = {}) {
  const nowMs = parseTimestamp(now) ?? Date.now();
  const currentWeekStart = startOfWeekUtc(nowMs);
  const earliestAllowedWeek = currentWeekStart - (MAX_WEEKS - 1) * WEEK_MS;

  const safeWorkouts = Array.isArray(workouts) ? workouts : [];

  // Initialize per-ticker aggregates across all valid workouts.
  const aggBySymbol = new Map();
  for (const ticker of TICKERS) {
    aggBySymbol.set(ticker.symbol, {
      weeks: new Map(), // weekStartMs -> { sets, tonnage, durationSec, distanceM, score }
      lastTradedMs: null,
      totalSets: 0,
      totalTonnageKg: 0,
      weekdaySets: [0, 0, 0, 0, 0, 0, 0], // 0=Sun..6=Sat
    });
  }

  let validWorkoutCount = 0;
  let firstWorkoutMs = null;
  let lastWorkoutMs = null;
  let earliestActivityWeek = null;
  let unclassifiedSets = 0;

  for (const workout of safeWorkouts) {
    if (!workout || typeof workout !== "object") continue;
    const startMs = parseTimestamp(workout.start_time ?? workout.startTime);
    if (startMs === null) continue;

    validWorkoutCount += 1;
    if (firstWorkoutMs === null || startMs < firstWorkoutMs) firstWorkoutMs = startMs;
    if (lastWorkoutMs === null || startMs > lastWorkoutMs) lastWorkoutMs = startMs;

    const wkStart = startOfWeekUtc(startMs);
    const weekday = new Date(startMs).getUTCDay();
    const exercises = Array.isArray(workout.exercises) ? workout.exercises : [];

    for (const exercise of exercises) {
      if (!exercise || typeof exercise !== "object") continue;
      const sets = Array.isArray(exercise.sets) ? exercise.sets : [];
      if (sets.length === 0) continue;

      const templateId = exercise.exercise_template_id ?? exercise.exerciseTemplateId ?? null;
      const rawMuscle = lookupMuscle(templateMuscleById, templateId);
      const muscle = typeof rawMuscle === "string" ? rawMuscle.trim().toLowerCase() : "";
      const symbol = muscle && muscle !== "other" ? MUSCLE_TO_SYMBOL[muscle] || null : null;

      let nonWarmupCount = 0;
      let exTonnage = 0;
      let exDuration = 0;
      let exDistance = 0;

      for (const set of sets) {
        if (!set || typeof set !== "object") continue;
        const setType = typeof set.type === "string" ? set.type.trim().toLowerCase() : "normal";
        if (setType === "warmup") continue;

        nonWarmupCount += 1;
        const w = finitePos(set.weight_kg ?? set.weightKg);
        const r = finitePos(set.reps);
        if (w > 0 && r > 0) exTonnage += w * r;
        exDuration += finitePos(set.duration_seconds ?? set.durationSeconds);
        exDistance += finitePos(set.distance_meters ?? set.distanceMeters);
      }

      if (nonWarmupCount === 0) continue;

      if (!symbol) {
        unclassifiedSets += nonWarmupCount;
        continue;
      }

      const agg = aggBySymbol.get(symbol);
      if (agg.lastTradedMs === null || startMs > agg.lastTradedMs) {
        agg.lastTradedMs = startMs;
      }
      agg.totalSets += nonWarmupCount;
      agg.totalTonnageKg += exTonnage;
      agg.weekdaySets[weekday] += nonWarmupCount;

      if (wkStart >= earliestAllowedWeek && wkStart <= currentWeekStart) {
        if (earliestActivityWeek === null || wkStart < earliestActivityWeek) {
          earliestActivityWeek = wkStart;
        }
        let bucket = agg.weeks.get(wkStart);
        if (!bucket) {
          bucket = { sets: 0, tonnage: 0, durationSec: 0, distanceM: 0, score: 0 };
          agg.weeks.set(wkStart, bucket);
        }
        bucket.sets += nonWarmupCount;
        bucket.tonnage += exTonnage;
        bucket.durationSec += exDuration;
        bucket.distanceM += exDistance;
        bucket.score += exTonnage + 100 * nonWarmupCount + exDuration / 6 + exDistance / 10;
      }
    }
  }

  // Build weekly timeline ending on currentWeekStart.
  // Start at first-activity week if more recent than 26 weeks ago, with min 4 buckets.
  const minWindowStart = currentWeekStart - (MIN_WEEKS - 1) * WEEK_MS;
  let windowStart;
  if (earliestActivityWeek === null) {
    windowStart = minWindowStart;
  } else {
    windowStart = Math.max(earliestAllowedWeek, Math.min(earliestActivityWeek, minWindowStart));
  }

  const weekStarts = [];
  for (let w = windowStart; w <= currentWeekStart; w += WEEK_MS) {
    weekStarts.push(w);
  }

  const allAlerts = [];

  const tickers = TICKERS.map((spec) => {
    const agg = aggBySymbol.get(spec.symbol);

    const rawBuckets = weekStarts.map((w) => {
      const b = agg.weeks.get(w);
      return {
        weekStartMs: w,
        weekStart: isoDate(w),
        sets: b ? b.sets : 0,
        tonnage: b ? Math.round(b.tonnage) : 0,
        score: b ? round2(b.score) : 0,
      };
    });

    const firstActiveIdx = rawBuckets.findIndex((b) => b.score > 0);
    const activeScores = rawBuckets.filter((b) => b.score > 0).map((b) => b.score);
    const baselineSlice = activeScores.slice(0, 4);
    const baseline =
      baselineSlice.length > 0
        ? baselineSlice.reduce((sum, val) => sum + val, 0) / baselineSlice.length
        : 0;

    const series = [];
    for (let i = 0; i < rawBuckets.length; i++) {
      const b = rawBuckets[i];
      if (firstActiveIdx === -1 || i < firstActiveIdx || baseline <= 0) {
        series.push({
          weekStart: b.weekStart,
          open: 100,
          high: 100,
          low: 100,
          close: 100,
          sets: b.sets,
          tonnage: b.tonnage,
          score: b.score,
          listed: false,
        });
        continue;
      }

      const trailStart = Math.max(firstActiveIdx, i - 3);
      let trailSum = 0;
      let trailCount = 0;
      for (let j = trailStart; j <= i; j++) {
        trailSum += rawBuckets[j].score;
        trailCount += 1;
      }
      const trailingAvg = trailCount > 0 ? trailSum / trailCount : 0;
      const rawClose = (100 * (0.65 * trailingAvg + 0.35 * b.score)) / baseline;
      const close = round2(Math.max(1, rawClose));
      const open = i === 0 ? 100 : series[i - 1].close;
      const high = round2(Math.max(open, close) * 1.004);
      const low = round2(Math.min(open, close) * 0.996);

      series.push({
        weekStart: b.weekStart,
        open,
        high,
        low,
        close,
        sets: b.sets,
        tonnage: b.tonnage,
        score: b.score,
        listed: true,
      });
    }

    const lastPoint = series[series.length - 1];
    const prevPoint = series.length >= 2 ? series[series.length - 2] : lastPoint;
    const fourWeeksAgoPoint =
      series.length >= 5 ? series[series.length - 5] : series[0];

    const changePct =
      firstActiveIdx === -1 ? 0 : pctChange(lastPoint.close, prevPoint.close);
    const change4wPct =
      firstActiveIdx === -1 ? 0 : pctChange(lastPoint.close, fourWeeksAgoPoint.close);

    const lastTradedDaysAgo =
      agg.lastTradedMs === null
        ? null
        : Math.max(0, Math.floor((nowMs - agg.lastTradedMs) / DAY_MS));

    let maxPriorClose = 0;
    let maxPriorWeekTonnage = 0;
    let listedWeeks = 0;
    for (let i = 0; i < series.length; i++) {
      if (series[i].listed) listedWeeks += 1;
      if (i < series.length - 1) {
        if (series[i].listed && series[i].close > maxPriorClose) {
          maxPriorClose = series[i].close;
        }
        if (series[i].tonnage > maxPriorWeekTonnage) {
          maxPriorWeekTonnage = series[i].tonnage;
        }
      }
    }

    const active = lastTradedDaysAgo !== null && lastTradedDaysAgo < 14;
    const allTimeHigh =
      active &&
      lastPoint.listed &&
      lastPoint.sets > 0 &&
      lastPoint.close >= (maxPriorClose > 0 ? maxPriorClose : lastPoint.close);

    let status = "LISTED";
    if (lastTradedDaysAgo === null) {
      status = "NEVER LISTED";
    } else if (lastTradedDaysAgo >= 28) {
      status = "DELISTED";
    } else if (lastTradedDaysAgo >= 14) {
      status = "DELISTING WARNING";
    } else if (allTimeHigh) {
      status = "ALL-TIME HIGH";
    }

    const prev4End = series.length - 1;
    const prev4Start = Math.max(0, prev4End - 4);
    let prev4SetsSum = 0;
    let prev4Count = 0;
    for (let i = prev4Start; i < prev4End; i++) {
      prev4SetsSum += series[i].sets;
      prev4Count += 1;
    }
    const prev4wkAvgSets = prev4Count > 0 ? prev4SetsSum / prev4Count : 0;

    const trailing4AllActive =
      series.length >= 4 && series.slice(-4).every((p) => p.sets > 0);

    const activeWeeks = series.filter((p) => p.sets > 0).length;
    const mondaySets = agg.weekdaySets[1];
    const mondaySharePct =
      agg.totalSets > 0 ? round2((mondaySets / agg.totalSets) * 100) : 0;

    const tickerObj = {
      symbol: spec.symbol,
      slug: spec.slug,
      name: spec.name,
      sector: spec.sector,
      price: lastPoint.close,
      changePct,
      change4wPct,
      volumeSets: lastPoint.sets,
      tonnageKg: lastPoint.tonnage,
      lastTradedDaysAgo,
      status,
      allTimeHigh,
      totalSets: agg.totalSets,
      totalTonnageKg: Math.round(agg.totalTonnageKg),
      activeWeeks,
      mondaySharePct,
      sparkline: series.map((p) => p.close),
      series,
      alerts: [],
    };

    const tickerAlerts = buildAlertsForTicker(tickerObj, {
      series,
      firstActiveIdx,
      currentWeekSets: lastPoint.sets,
      prev4wkAvgSets,
      currentWeekTonnage: lastPoint.tonnage,
      maxPriorWeekTonnage,
      listedWeeks,
      trailing4AllActive,
      mondaySets,
      totalSets: agg.totalSets,
    });

    tickerObj.alerts = tickerAlerts;
    allAlerts.push(...tickerAlerts);

    return tickerObj;
  });

  // Sort alerts: alert > warn > info; prefer distinct non-dividend stories first within info.
  const storyBonus = (a) => {
    if (a.text.includes("Consistency dividend")) return 2;
    if (a.text.includes("Never listed")) return 1;
    return 0;
  };
  const alerts = allAlerts
    .map((alert, idx) => ({ alert, idx }))
    .sort((a, b) => {
      const rankDiff =
        (SEVERITY_RANK[a.alert.severity] ?? 9) - (SEVERITY_RANK[b.alert.severity] ?? 9);
      if (rankDiff !== 0) return rankDiff;
      const bonusDiff = storyBonus(a.alert) - storyBonus(b.alert);
      return bonusDiff !== 0 ? bonusDiff : a.idx - b.idx;
    })
    .slice(0, MAX_ALERTS)
    .map((entry) => entry.alert);

  const workoutCount =
    typeof totalWorkoutCount === "number" && Number.isFinite(totalWorkoutCount) && totalWorkoutCount >= validWorkoutCount
      ? Math.round(totalWorkoutCount)
      : validWorkoutCount;

  return {
    mode,
    workoutCount,
    firstWorkoutDate: firstWorkoutMs !== null ? isoDate(firstWorkoutMs) : null,
    lastWorkoutDate: lastWorkoutMs !== null ? isoDate(lastWorkoutMs) : null,
    ipo: workoutCount < 3,
    unclassifiedSets,
    truncated: Boolean(truncated),
    generatedAt: new Date(nowMs).toISOString(),
    alerts,
    tickers,
  };
}
