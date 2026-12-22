import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, BarChart3, CalendarDays, Clock3, FileDown, Files, GitCompare, RefreshCw, Search, TrendingUp, Users } from "lucide-react";
import { supabase } from "../lib/supabase";
import "./AdminAnalytics.css";
import AnalyticsPieChart from "./AnalyticsPieChart";

const GO_LIVE_DATE = "2026-10-14";
const MIN_BRANCH_SAMPLE = 30;
const MIN_MONITOR_PERIOD_VISITS = 10;

type Branch = { id: string; name: string; slug: string };
type Visit = {
  id: string;
  branch_id: string;
  visit_date: string;
  recorded_at: string;
  batch_id: string | null;
  outcome: "purchased" | "not_purchased";
  reason: string | null;
  unavailable_item_requested: boolean;
};
type AnalysisTab = "overview" | "branches" | "trends" | "reasons";
type PendingAlertItem = { id: string; branch_id: string; reported_on: string; status: "pending" | "reviewed" | "resolved" };

const REASON_GROUPS = [
  { id: "stock", label: "Stock", action: "Review stock levels, reorder points and suitable alternatives.", reasons: ["Item unavailable", "Preferred brand unavailable"] },
  { id: "price", label: "Price", action: "Review pricing and suitable lower-cost alternatives.", reasons: ["Price too high"] },
  { id: "intent", label: "Customer intent", action: "Review counselling, product information and follow-up.", reasons: ["Only enquiring", "Will buy later", "Customer changed mind"] },
  { id: "unknown", label: "Other / unknown", action: "Improve reason capture so recurring issues can be identified.", reasons: ["Other / Unknown"] },
] as const;

function dateKey(date: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
function shiftDate(key: string, amount: number) {
  const date = new Date(`${key}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}
function laterDate(first: string, second: string) {
  return first > second ? first : second;
}
function percent(numerator: number, denominator: number) {
  return denominator ? Math.round(numerator / denominator * 100) : 0;
}
const TABS: { id: AnalysisTab; label: string; description: string }[] = [
  { id: "overview", label: "Overview", description: "Key metrics and a quick summary of branch activity." },
  { id: "branches", label: "Branches", description: "Compare visit volume, outcomes and conversion across branches." },
  { id: "trends", label: "Trends", description: "Review daily visit patterns over the selected period." },
  { id: "reasons", label: "Reasons", description: "Understand the most common reasons visits did not convert." },
];

export default function AdminAnalytics({ branches }: { branches: Branch[] }) {
  const [today, setToday] = useState(() => dateKey(new Date()));
  const earliest = laterDate(GO_LIVE_DATE, shiftDate(today, -89));
  const [startDate, setStartDate] = useState(() => laterDate(GO_LIVE_DATE, shiftDate(today, -30)));
  const [endDate, setEndDate] = useState(today);
  const [includeToday, setIncludeToday] = useState(false);
  const analysisEndDate = endDate === today && !includeToday ? shiftDate(today, -1) : endDate;
  const comparisonEndDate = endDate === today ? shiftDate(today, -1) : analysisEndDate;
  const comparisonRangeDays = comparisonEndDate >= startDate ? Math.round((Date.parse(comparisonEndDate + "T12:00:00Z") - Date.parse(startDate + "T12:00:00Z")) / 86400000) + 1 : 0;
  const rawPreviousStartDate = comparisonRangeDays > 0 ? shiftDate(startDate, -comparisonRangeDays) : shiftDate(startDate, -1);
  const previousStartDate = laterDate(GO_LIVE_DATE, rawPreviousStartDate);
  const previousEndDate = shiftDate(startDate, -1);
  const previousPeriodComplete = comparisonRangeDays > 0 && rawPreviousStartDate >= GO_LIVE_DATE;
  const previousPeriodDays = previousEndDate >= previousStartDate ? Math.round((Date.parse(previousEndDate + "T12:00:00Z") - Date.parse(previousStartDate + "T12:00:00Z")) / 86400000) + 1 : 0;
  const [activeTab, setActiveTab] = useState<AnalysisTab>("overview");
  const [visibleData, setVisibleData] = useState<Record<string, boolean>>({});
  const sectionOptions: Record<AnalysisTab, { id: string; label: string }[]> = {
    overview: [
      { id: "kpi-unavailable", label: "Unavailable-item requests" }, { id: "outcomes", label: "Outcome distribution chart" },
      { id: "weekday", label: "Visits by weekday" }, { id: "branch-snapshot", label: "Branch snapshot" },
      { id: "insights", label: "Quick insights" }, { id: "sales-opportunities", label: "Sales opportunity signals" },
    ],
    branches: [
      { id: "branch-kpis", label: "Branch summary metrics" }, { id: "branch-performance", label: "Branch performance breakdown" },
      { id: "branch-recording", label: "Branch recording activity" },
      { id: "branch-opportunities", label: "Branch opportunity signals" },
      { id: "branches-comparison", label: "Previous-period comparison" }, { id: "branch-period-chart", label: "Branch current vs previous comparison chart" },
    ],
    trends: [
      { id: "daily-trend", label: "Daily visit trend" }, { id: "weekday-conversion", label: "Purchase conversion by weekday" },
      { id: "hourly", label: "Record entry times by hour" },
      { id: "daily-averages", label: "Daily averages and peak days" },
      { id: "trends-comparison", label: "Previous-period comparison" }, { id: "period-daily-chart", label: "Daily visits: current vs previous period" }, { id: "weekday-outcomes", label: "Visit outcomes by weekday" },
    ],
    reasons: [
      { id: "reason-kpis", label: "Reason summary metrics" }, { id: "reason-breakdown", label: "No-purchase reasons" },
      { id: "reason-branches", label: "Reasons by branch" },
    ],
  };
  const isVisible = (id: string) => visibleData[id] !== false;
  const toggleData = (id: string, checked: boolean) => setVisibleData((current) => ({ ...current, [id]: checked }));
  const [minimumHourlyVisits, setMinimumHourlyVisits] = useState("0");
  const minimumHourlyVisitThreshold = Math.max(0, Math.floor(Number(minimumHourlyVisits) || 0));
  const [expandedReasonBranches, setExpandedReasonBranches] = useState<Record<string, boolean>>({});
  const [expandedBranchDetails, setExpandedBranchDetails] = useState<Record<string, boolean>>({});
  const setAllCurrent = (checked: boolean) => setVisibleData((current) => ({
    ...current,
    ...Object.fromEntries(sectionOptions[activeTab].map((item) => [item.id, checked])),
  }));
  const [selectedBranchId, setSelectedBranchId] = useState("all");
  const [visits, setVisits] = useState<Visit[]>([]);
  const [pendingAlertItems, setPendingAlertItems] = useState<PendingAlertItem[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [loadedRange, setLoadedRange] = useState("");

  useEffect(() => {
    const refreshToday = () => {
      if (document.visibilityState !== "visible") return;
      const nextToday = dateKey(new Date());
      if (nextToday === today) return;
      const nextEarliest = laterDate(GO_LIVE_DATE, shiftDate(nextToday, -89));
      setToday(nextToday);
      setStartDate((current) => current === laterDate(GO_LIVE_DATE, shiftDate(today, -30))
        ? laterDate(GO_LIVE_DATE, shiftDate(nextToday, -30))
        : current < nextEarliest ? nextEarliest : current);
      setEndDate((current) => current === today ? nextToday : current);
    };
    window.addEventListener("focus", refreshToday);
    document.addEventListener("visibilitychange", refreshToday);
    return () => {
      window.removeEventListener("focus", refreshToday);
      document.removeEventListener("visibilitychange", refreshToday);
    };
  }, [today]);

  const load = useCallback(async () => {
    if (!supabase) {
      setError("Analytics is unavailable because the database connection is not configured.");
      return;
    }
    if (!startDate || !endDate || startDate < earliest || startDate < GO_LIVE_DATE || endDate > today || startDate > analysisEndDate) {
      setError(`Choose a valid range from ${earliest} through ${analysisEndDate}. To analyse today, turn on Include today.`);
      return;
    }
    setLoading(true);
    setError("");
    const rows: Visit[] = [];
    for (let offset = 0; ; offset += 1000) {
      const result = await supabase
        .from("visits")
        .select("id,branch_id,visit_date,recorded_at,batch_id,outcome,reason,unavailable_item_requested")
        .gte("visit_date", previousStartDate)
        .lte("visit_date", analysisEndDate)
        .order("visit_date", { ascending: true })
        .order("id", { ascending: true })
        .range(offset, offset + 999);
      if (result.error) {
        setError(`Could not load analytics: ${result.error.message}`);
        setVisits([]);
        setLoading(false);
        return;
      }
      const page = (result.data ?? []) as Visit[];
      rows.push(...page);
      if (page.length < 1000) break;
    }
    const pendingResult = await supabase
      .from("unavailable_items")
      .select("id,branch_id,reported_on,status")
      .eq("status", "pending")
      .gte("reported_on", startDate)
      .lte("reported_on", analysisEndDate);
    setPendingAlertItems(pendingResult.error ? null : (pendingResult.data ?? []) as PendingAlertItem[]);
    setVisits(rows);
    setLoadedRange(`${startDate} to ${analysisEndDate}`);
    setLoading(false);
  }, [startDate, analysisEndDate, previousStartDate, earliest, today]);

  useEffect(() => { void load(); }, [load]);

  const currentVisits = useMemo(() => visits.filter((visit) => visit.visit_date >= startDate && visit.visit_date <= analysisEndDate), [visits, startDate, analysisEndDate]);
  const comparisonCurrentVisits = useMemo(() => visits.filter((visit) => visit.visit_date >= startDate && visit.visit_date <= comparisonEndDate), [visits, startDate, comparisonEndDate]);
  const rangeDays = comparisonRangeDays;
  const scopedCurrentVisits = useMemo(() => selectedBranchId === "all" ? currentVisits : currentVisits.filter((visit) => visit.branch_id === selectedBranchId), [currentVisits, selectedBranchId]);
  const scopedComparisonVisits = useMemo(() => selectedBranchId === "all" ? comparisonCurrentVisits : comparisonCurrentVisits.filter((visit) => visit.branch_id === selectedBranchId), [comparisonCurrentVisits, selectedBranchId]);
  const previousVisits = useMemo(() => visits.filter((visit) => visit.visit_date >= previousStartDate && visit.visit_date <= previousEndDate && (selectedBranchId === "all" || visit.branch_id === selectedBranchId)), [visits, previousStartDate, previousEndDate, selectedBranchId]);
  const analysisVisits = scopedCurrentVisits;
  const analysisBranches = useMemo(() => selectedBranchId === "all" ? branches : branches.filter((branch) => branch.id === selectedBranchId), [branches, selectedBranchId]);

  const branchStats = useMemo(() => analysisBranches.map((branch) => {
    const rows = analysisVisits.filter((visit) => visit.branch_id === branch.id);
    const purchases = rows.filter((visit) => visit.outcome === "purchased").length;
    const noPurchase = rows.filter((visit) => visit.outcome === "not_purchased").length;
    const resolved = purchases + noPurchase;
    return {
      ...branch,
      total: rows.length,
      purchases,
      noPurchase,
      resolved,
      conversion: percent(purchases, resolved),
      unavailable: rows.filter((visit) => visit.unavailable_item_requested).length,
    };
  }), [analysisBranches, analysisVisits]);

  const comparisonBranchStats = useMemo(() => analysisBranches.map((branch) => {
    const rows = scopedComparisonVisits.filter((visit) => visit.branch_id === branch.id);
    const purchases = rows.filter((visit) => visit.outcome === "purchased").length;
    const noPurchase = rows.filter((visit) => visit.outcome === "not_purchased").length;
    const resolved = purchases + noPurchase;
    return { ...branch, total: rows.length, purchases, noPurchase, resolved, conversion: percent(purchases, resolved) };
  }), [analysisBranches, scopedComparisonVisits]);

  const previousBranchStats = useMemo(() => analysisBranches.map((branch) => {
    const rows = previousVisits.filter((visit) => visit.branch_id === branch.id);
    const purchases = rows.filter((visit) => visit.outcome === "purchased").length;
    const resolved = rows.length;
    return { id: branch.id, name: branch.name, total: rows.length, purchases, resolved, conversion: percent(purchases, resolved) };
  }), [analysisBranches, previousVisits]);



  const purchases = analysisVisits.filter((visit) => visit.outcome === "purchased").length;
  const noPurchase = analysisVisits.filter((visit) => visit.outcome === "not_purchased").length;
  const resolved = analysisVisits.length;
  const conversion = percent(purchases, resolved);
  const noPurchaseRate = percent(noPurchase, resolved);
  const noPurchaseShare = percent(noPurchase, analysisVisits.length);
  const unavailableRequests = analysisVisits.filter((visit) => visit.unavailable_item_requested).length;
  const comparisonPurchases = scopedComparisonVisits.filter((visit) => visit.outcome === "purchased").length;
  const comparisonNoPurchase = scopedComparisonVisits.filter((visit) => visit.outcome === "not_purchased").length;
  const comparisonResolved = comparisonPurchases + comparisonNoPurchase;
  const comparisonConversion = percent(comparisonPurchases, comparisonResolved);
  const previousPurchases = previousVisits.filter((visit) => visit.outcome === "purchased").length;
  const previousNoPurchase = previousVisits.filter((visit) => visit.outcome === "not_purchased").length;
  const previousResolved = previousVisits.length;
  const previousConversion = percent(previousPurchases, previousResolved);
  const comparisonStats = [
    { label: "Total visits", current: scopedComparisonVisits.length, previous: previousVisits.length },
    { label: "Purchases", current: comparisonPurchases, previous: previousPurchases },
    { label: "No purchase", current: comparisonNoPurchase, previous: previousNoPurchase },
    { label: "Conversion", current: comparisonConversion, previous: previousConversion, percentagePoints: true },
  ].map((item) => {
    const baselineAvailable = previousPeriodComplete && (item.percentagePoints ? previousResolved > 0 && comparisonResolved > 0 : previousVisits.length > 0);
    const partialBaseline = !previousPeriodComplete && previousPeriodDays > 0;
    const delta = item.current - item.previous;
    const change = baselineAvailable && !item.percentagePoints && item.previous > 0
      ? Math.round((item.current - item.previous) / item.previous * 100)
      : null;
    return { ...item, delta, change, baselineAvailable, partialBaseline };
  });

  const historicalBranchMonitoring = comparisonBranchStats.map((current) => {
    const previous = previousBranchStats.find((item) => item.id === current.id);
    const previousTotal = previous?.total ?? 0;
    const visitDelta = current.total - previousTotal;
    const visitChange = previousTotal > 0 ? Math.round(visitDelta / previousTotal * 100) : null;
    const conversionDelta = current.conversion - (previous?.conversion ?? 0);
    const sampleSufficient = current.total >= MIN_MONITOR_PERIOD_VISITS && previousTotal >= MIN_MONITOR_PERIOD_VISITS;
    const volumeReview = sampleSufficient && previousTotal > 0 && Math.abs(visitDelta) >= 5 && Math.abs(visitChange ?? 0) >= 30;
    const conversionReview = sampleSufficient && Math.abs(conversionDelta) >= 10;
    return {
      ...current,
      previousTotal,
      previousPurchases: previous?.purchases ?? 0,
      previousConversion: previous?.conversion ?? 0,
      visitDelta,
      visitChange,
      conversionDelta,
      sampleSufficient,
      volumeReview,
      conversionReview,
      needsReview: volumeReview || conversionReview,
    };
  });
  const overallVisitDelta = scopedComparisonVisits.length - previousVisits.length;
  const overallVisitChange = previousVisits.length > 0 ? Math.round(overallVisitDelta / previousVisits.length * 100) : null;
  const overallConversionDelta = comparisonConversion - previousConversion;
  const overallSampleSufficient = scopedComparisonVisits.length >= MIN_MONITOR_PERIOD_VISITS && previousVisits.length >= MIN_MONITOR_PERIOD_VISITS;
  const overallVolumeReview = overallSampleSufficient && previousVisits.length > 0 && Math.abs(overallVisitDelta) >= 5 && Math.abs(overallVisitChange ?? 0) >= 30;
  const overallConversionReview = overallSampleSufficient && Math.abs(overallConversionDelta) >= 10;

  const hourlyAnalysis = useMemo(() => {
    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, label: new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", hour: "numeric", hour12: true }).format(new Date(Date.UTC(2026, 0, 1, hour - 1))), total: 0, purchases: 0, noPurchase: 0 }));
    let batchExcluded = 0;
    let beforeOpeningExcluded = 0;
    let invalidTimestampExcluded = 0;
    analysisVisits.forEach((visit) => {
      if (visit.batch_id) { batchExcluded += 1; return; }
      const date = new Date(visit.recorded_at);
      if (Number.isNaN(date.getTime())) { invalidTimestampExcluded += 1; return; }
      const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", hourCycle: "h23" }).format(date));
      const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Africa/Lagos", weekday: "short" }).format(date);
      const openingHour = weekday === "Sun" ? 14 : 8;
      if (hour < openingHour) { beforeOpeningExcluded += 1; return; }
      hours[hour].total += 1;
      if (visit.outcome === "purchased") hours[hour].purchases += 1;
      else hours[hour].noPurchase += 1;
    });
    return { hours, batchExcluded, beforeOpeningExcluded, invalidTimestampExcluded };
  }, [analysisVisits]);
  const busyHourStats = hourlyAnalysis.hours;
  const visibleBusyHourStats = busyHourStats.filter((hour) => hour.total >= minimumHourlyVisitThreshold);
  const peakHour = [...visibleBusyHourStats].filter((hour) => hour.total > 0).sort((a, b) => b.total - a.total)[0];
  const quietHour = [...visibleBusyHourStats].filter((hour) => hour.total > 0).sort((a, b) => a.total - b.total)[0];

  const dailyStats = useMemo(() => {
    const days: { date: string; total: number; purchases: number; noPurchase: number }[] = [];
    for (let cursor = startDate; cursor <= analysisEndDate; cursor = shiftDate(cursor, 1)) {
      const rows = analysisVisits.filter((visit) => visit.visit_date === cursor);
      days.push({
        date: cursor,
        total: rows.length,
        purchases: rows.filter((visit) => visit.outcome === "purchased").length,
        noPurchase: rows.filter((visit) => visit.outcome === "not_purchased").length,
      });
    }
    return days;
  }, [analysisVisits, startDate, analysisEndDate]);
  const completedDailyStats = dailyStats.filter((day) => day.date < today);
  const periodDailyComparison = useMemo(() => Array.from({ length: rangeDays }, (_, index) => {
    const currentDate = shiftDate(startDate, index);
    const previousDate = shiftDate(previousStartDate, index);
    return {
      index: index + 1,
      current: scopedComparisonVisits.filter((visit) => visit.visit_date === currentDate).length,
      previous: previousVisits.filter((visit) => visit.visit_date === previousDate).length,
    };
  }), [rangeDays, startDate, previousStartDate, scopedComparisonVisits, previousVisits]);
  const maxPeriodDaily = Math.max(1, ...periodDailyComparison.flatMap((day) => [day.current, day.previous]));
  const activeDays = completedDailyStats.filter((day) => day.total > 0);
  const averageDailyFootfall = activeDays.length ? activeDays.reduce((total, day) => total + day.total, 0) / activeDays.length : 0;
  const busiestDay = [...activeDays].sort((a, b) => b.total - a.total)[0];
  const quietestRecordedDay = [...activeDays].sort((a, b) => a.total - b.total)[0];

  const noPurchaseVisits = useMemo(() => analysisVisits.filter((visit) => visit.outcome === "not_purchased"), [analysisVisits]);
  const reasonStats = useMemo(() => {
    const counts = new Map<string, number>();
    noPurchaseVisits.forEach((visit) => {
      const reason = visit.reason?.trim() || "Not recorded";
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
    });
    return [...counts.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
  }, [noPurchaseVisits]);
  const reasonGroupStats = useMemo(() => REASON_GROUPS.map((group) => {
    const reasons = reasonStats.filter((item) => (group.reasons as readonly string[]).includes(item.reason) || (group.id === "unknown" && item.reason === "Not recorded"));
    const count = reasons.reduce((total, item) => total + item.count, 0);
    return { ...group, count, shareOfNoPurchase: percent(count, noPurchaseVisits.length), reasons };
  }), [reasonStats, noPurchaseVisits.length]);
  const stockRelatedNoPurchase = reasonStats.filter((item) => item.reason === "Item unavailable" || item.reason === "Preferred brand unavailable").reduce((total, item) => total + item.count, 0);
  const priceRelatedNoPurchase = reasonStats.find((item) => item.reason === "Price too high")?.count ?? 0;
  const stockRelatedNoPurchaseRate = percent(stockRelatedNoPurchase, analysisVisits.length);
  const priceRelatedNoPurchaseRate = percent(priceRelatedNoPurchase, analysisVisits.length);
  const partialPurchaseStockGaps = analysisVisits.filter((visit) => visit.outcome === "purchased" && visit.unavailable_item_requested).length;
  const customerIntentNoPurchase = noPurchaseVisits.filter((visit) => ["Only enquiring", "Will buy later", "Customer changed mind"].includes(visit.reason ?? "")).length;
  const missingReasonCount = reasonStats.find((item) => item.reason === "Not recorded")?.count ?? 0;
  const salesOpportunitySignals = [
    { id: "stock", label: "No-purchase visits linked to stock", count: stockRelatedNoPurchase, denominator: noPurchaseVisits.length, description: "Customers left without purchasing because an item or preferred brand was unavailable.", action: "Review repeated unavailable-item reports and check whether suitable alternatives were offered." },
    { id: "price", label: "No-purchase visits linked to price", count: priceRelatedNoPurchase, denominator: noPurchaseVisits.length, description: "Customers selected Price too high as their reason for not purchasing.", action: "Review lower-cost alternatives and the products most often associated with price concerns." },
    { id: "partial", label: "Purchases with a stock gap", count: partialPurchaseStockGaps, denominator: purchases, description: "A purchase was recorded, but the visit was also flagged because at least one requested item was unavailable.", action: "Review these visits as possible incomplete baskets. Footlytics does not record the value of the missing items." },
    { id: "intent", label: "No-purchase visits linked to customer intent", count: customerIntentNoPurchase, denominator: noPurchaseVisits.length, description: "Customers were enquiring, planned to buy later, or changed their minds.", action: "Review counselling, product information and follow-up opportunities without assuming these visits will convert later." },
  ];
  const salesOpportunityInsights = analysisVisits.length === 0
    ? ["No visits were recorded in this period and branch scope, so sales opportunity signals cannot be calculated."]
    : [
        stockRelatedNoPurchase > priceRelatedNoPurchase
          ? "Stock availability is the larger recorded barrier in this period. Prioritise checking repeated unavailable-item reports before making purchasing decisions."
          : priceRelatedNoPurchase > stockRelatedNoPurchase
            ? "Price is the larger of the two measured stock and price barriers in this period. Review alternatives and price concerns before changing stock priorities."
            : "The recorded stock and price barriers are equal or absent in this period. Review the individual reason counts before choosing an action.",
        partialPurchaseStockGaps > 0
          ? partialPurchaseStockGaps + " completed purchases were also flagged for unavailable items. These may represent incomplete baskets, but Footlytics cannot estimate their missing value."
          : "No purchases in this period were flagged with an unavailable-item gap.",
        missingReasonCount > 0
          ? missingReasonCount + " no-purchase visits have no recorded reason. Improving reason capture will make opportunity analysis more useful."
          : "Every no-purchase visit in this period has a recorded reason."
      ];

  const branchRecordingStats = useMemo(() => {
    const completedEndDate = analysisEndDate < today ? analysisEndDate : shiftDate(today, -1);
    const completedDays = completedEndDate >= startDate
      ? Math.round((Date.parse(completedEndDate + "T12:00:00Z") - Date.parse(startDate + "T12:00:00Z")) / 86400000) + 1
      : 0;
    return analysisBranches.map((branch) => {
      const recordedDays = new Set(analysisVisits
        .filter((visit) => visit.branch_id === branch.id && visit.visit_date >= startDate && visit.visit_date <= completedEndDate)
        .map((visit) => visit.visit_date)).size;
      return { ...branch, recordedDays, completedDays };
    });
  }, [analysisBranches, analysisVisits, startDate, analysisEndDate, today]);

  const reasonBranchStats = useMemo(() => analysisBranches.map((branch) => {
    const branchNoPurchase = analysisVisits.filter((visit) => visit.branch_id === branch.id && visit.outcome === "not_purchased");
    const counts = new Map<string, number>();
    branchNoPurchase.forEach((visit) => {
      const reason = visit.reason?.trim() || "Not recorded";
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
    });
    return { ...branch, total: branchNoPurchase.length, reasons: [...counts.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count) };
  }), [analysisBranches, analysisVisits]);

  const weekdayStats = useMemo(() => {
    const labels = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const totals = labels.map((label, index) => ({ label, index, total: 0, purchases: 0, noPurchase: 0, occurrences: 0 }));
    completedDailyStats.forEach((day) => {
      const weekday = new Date(`${day.date}T12:00:00Z`).getUTCDay();
      totals[weekday].total += day.total;
      totals[weekday].purchases += day.purchases;
      totals[weekday].noPurchase += day.noPurchase;
      totals[weekday].occurrences += 1;
    });
    return totals.map((day) => ({ ...day, average: day.occurrences ? day.total / day.occurrences : 0 }));
  }, [completedDailyStats]);
  const outcomeStats = [
    { label: "Purchased", count: purchases, color: "#23875b" },
    { label: "No purchase", count: noPurchase, color: "#e27b48" },
  ];
  const peak = Math.max(1, ...dailyStats.map((day) => day.total));
  const maxHour = Math.max(1, ...visibleBusyHourStats.map((hour) => hour.total));
  const maxBranch = Math.max(1, ...branchStats.map((branch) => branch.total));
  const topBranch = [...branchStats].filter((item) => item.resolved >= MIN_BRANCH_SAMPLE).sort((a, b) => b.conversion - a.conversion)[0];
  const busiestBranch = [...branchStats].filter((item) => item.total > 0).sort((a, b) => b.total - a.total)[0];
  const lowestConversionBranch = [...branchStats].filter((item) => item.resolved >= MIN_BRANCH_SAMPLE).sort((a, b) => a.conversion - b.conversion)[0];
  const mostNoPurchaseBranch = [...branchStats].filter((item) => item.noPurchase > 0).sort((a, b) => b.noPurchase - a.noPurchase)[0];
  const mostUnavailableBranch = [...branchStats].filter((item) => item.unavailable > 0).sort((a, b) => b.unavailable - a.unavailable)[0];
  const scopeLabel = selectedBranchId === "all"
    ? "Across the selected branches"
    : `At ${analysisBranches[0]?.name ?? "the selected branch"}`;
  const branchReasonSummary = reasonBranchStats.map((branch) => {
    const topReason = branch.reasons[0];
    const stockCount = branch.reasons
      .filter((item) => ["Item unavailable", "Preferred brand unavailable"].includes(item.reason))
      .reduce((total, item) => total + item.count, 0);
    const priceCount = branch.reasons.find((item) => item.reason === "Price too high")?.count ?? 0;
    const intentCount = branch.reasons
      .filter((item) => ["Only enquiring", "Will buy later", "Customer changed mind"].includes(item.reason))
      .reduce((total, item) => total + item.count, 0);
    const missingCount = branch.reasons.find((item) => item.reason === "Not recorded")?.count ?? 0;
    return { ...branch, topReason, stockCount, priceCount, intentCount, missingCount };
  });
  const branchOpportunityStats = branchStats.map((branch) => {
    const reasons = branchReasonSummary.find((item) => item.id === branch.id);
    const stockNoPurchase = reasons?.stockCount ?? 0;
    const priceNoPurchase = reasons?.priceCount ?? 0;
    const intentNoPurchase = reasons?.intentCount ?? 0;
    const unrecordedReasons = reasons?.missingCount ?? 0;
    const partialPurchaseStockGaps = analysisVisits.filter((visit) =>
      visit.branch_id === branch.id && visit.outcome === "purchased" && visit.unavailable_item_requested
    ).length;
    const stockNoPurchaseRate = percent(stockNoPurchase, branch.noPurchase);
    const priceNoPurchaseRate = percent(priceNoPurchase, branch.noPurchase);
    const reasonCoverage = percent(branch.noPurchase - unrecordedReasons, branch.noPurchase);
    const primarySignal = [
      { key: "stock", label: "stock availability", count: stockNoPurchase },
      { key: "price", label: "price concerns", count: priceNoPurchase },
      { key: "intent", label: "customer intent", count: intentNoPurchase },
      { key: "unrecorded", label: "unrecorded reasons", count: unrecordedReasons },
    ].sort((a, b) => b.count - a.count)[0];
    let action = "Continue monitoring this branch. The current records do not show a clear recurring barrier to prioritise.";
    if (branch.total === 0) {
      action = "No visits were recorded. Confirm whether the branch was open and whether visits were entered before drawing conclusions.";
    } else if (branch.noPurchase === 0) {
      action = "No no-purchase visits were recorded. Continue monitoring as more visits are captured.";
    } else if (primarySignal?.key === "stock" && primarySignal.count > 0) {
      action = `Review the unavailable-item reports for ${branch.name}. Check which requested items recur before making restocking decisions.`;
    } else if (primarySignal?.key === "price" && primarySignal.count > 0) {
      action = `Review the price concerns recorded at ${branch.name}. Check whether suitable lower-cost alternatives can be offered.`;
    } else if (primarySignal?.key === "intent" && primarySignal.count > 0) {
      action = `Review how enquiries are handled at ${branch.name}. Clear product information may help customers make informed decisions, but future purchases cannot be assumed.`;
    } else if (primarySignal?.key === "unrecorded" && primarySignal.count > 0) {
      action = `Improve reason capture at ${branch.name}. Staff should record why customers leave without buying whenever that information is available.`;
    }
    return {
      ...branch, stockNoPurchase, priceNoPurchase, intentNoPurchase, unrecordedReasons,
      partialPurchaseStockGaps, stockNoPurchaseRate, priceNoPurchaseRate, reasonCoverage,
      primarySignal, action,
    };
  });
  const busiestDayBranchStats = busiestDay
    ? analysisBranches.map((branch) => ({
        ...branch,
        total: analysisVisits.filter((visit) => visit.branch_id === branch.id && visit.visit_date === busiestDay.date).length,
      })).filter((branch) => branch.total > 0).sort((a, b) => b.total - a.total)
    : [];
  const branchDailyPeaks = analysisBranches.map((branch) => {
    const days = completedDailyStats.map((day) => ({
      date: day.date,
      total: analysisVisits.filter((visit) => visit.branch_id === branch.id && visit.visit_date === day.date).length,
    })).filter((day) => day.total > 0).sort((a, b) => b.total - a.total);
    return { ...branch, peakDay: days[0] };
  }).filter((branch) => branch.peakDay);
  const branchHourlyPeaks = analysisBranches.map((branch) => {
    const counts = new Map<number, number>();
    analysisVisits.filter((visit) => visit.branch_id === branch.id && !visit.batch_id).forEach((visit) => {
      const timestamp = new Date(visit.recorded_at);
      if (Number.isNaN(timestamp.getTime())) return;
      const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", hourCycle: "h23" }).format(timestamp));
      const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Africa/Lagos", weekday: "short" }).format(timestamp);
      if (hour < (weekday === "Sun" ? 14 : 8)) return;
      counts.set(hour, (counts.get(hour) ?? 0) + 1);
    });
    const peak = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    return { ...branch, peakHour: peak ? busyHourStats[peak[0]] : undefined, peakCount: peak?.[1] ?? 0 };
  }).filter((branch) => branch.peakCount > 0);
  const operationalPatternStats = branchStats.map((branch) => {
    const visits = analysisVisits.filter((visit) => visit.branch_id === branch.id);
    const activeDays = new Set(visits.map((visit) => visit.visit_date)).size;
    const noPurchaseVisits = visits.filter((visit) => visit.outcome === "not_purchased");
    const categories = [
      { id: "stock", label: "Stock availability", reasons: ["Item unavailable", "Preferred brand unavailable"] },
      { id: "price", label: "Price concerns", reasons: ["Price too high"] },
      { id: "customer-intent", label: "Customer intent", reasons: ["Only enquiring", "Will buy later", "Customer changed mind"] },
      { id: "unrecorded", label: "Reasons not recorded", reasons: ["Not recorded"] },
    ].map((category) => {
      const matching = noPurchaseVisits.filter((visit) =>
        category.reasons.includes(visit.reason?.trim() || "Not recorded")
      );
      const days = new Set(matching.map((visit) => visit.visit_date)).size;
      return {
        ...category,
        visits: matching.length,
        days,
        status: days >= 2 && matching.length >= 2
          ? "Recurring in recorded activity"
          : matching.length > 0
            ? "Limited evidence"
            : "No recorded instances",
      };
    }).filter((item) => item.visits > 0);
    const partialVisits = visits.filter((visit) => visit.outcome === "purchased" && visit.unavailable_item_requested);
    const partialDays = new Set(partialVisits.map((visit) => visit.visit_date)).size;
    return {
      ...branch,
      activeDays,
      categories,
      partialPurchaseStockGaps: partialVisits.length,
      partialPurchaseStockGapDays: partialDays,
      partialPurchaseStatus: partialDays >= 2 && partialVisits.length >= 2
        ? "Recurring in recorded activity"
        : partialVisits.length > 0
          ? "Limited evidence"
          : "No recorded instances",
    };
  }).filter((branch) => branch.total > 0);

  const managementAlerts = useMemo(() => {
    const alerts: { id: string; branch: string; level: "action" | "review" | "monitor"; title: string; detail: string; action: string }[] = [];
    const branchName = new Map(branches.map((branch) => [branch.id, branch.name]));
    if (pendingAlertItems === null) {
      alerts.push({ id: "pending-unavailable", branch: selectedBranchId === "all" ? "All selected branches" : branchName.get(selectedBranchId) ?? "Selected branch", level: "monitor", title: "Unavailable-item backlog could not be checked", detail: "The pending-item status query failed. Other analytics alerts remain available.", action: "Refresh the report and check the unavailable-item review screen." });
    } else {
      const scopedPending = pendingAlertItems.filter((item) => selectedBranchId === "all" || item.branch_id === selectedBranchId);
      const todayKey = dateKey(new Date());
      const overdueByBranch = new Map<string, number>();
      scopedPending.forEach((item) => {
        const age = Math.floor((Date.parse(todayKey + "T12:00:00Z") - Date.parse(item.reported_on + "T12:00:00Z")) / 86400000);
        if (age > 7) overdueByBranch.set(item.branch_id, (overdueByBranch.get(item.branch_id) ?? 0) + 1);
      });
      overdueByBranch.forEach((count, branchId) => alerts.push({
        id: "pending-" + branchId, branch: branchName.get(branchId) ?? "Branch",
        level: "action", title: count + " pending unavailable-item " + (count === 1 ? "report" : "reports") + " older than 7 days",
        detail: "These reports are still marked pending in the selected reporting period.",
        action: "Review the outstanding reports and update their status where appropriate.",
      }));
    }
    operationalPatternStats.forEach((branch) => {
      branch.categories.filter((pattern) => pattern.days >= 2 && pattern.visits >= 2 && (pattern.id === "stock" || pattern.id === "price")).forEach((pattern) => alerts.push({
        id: "pattern-" + branch.id + "-" + pattern.id, branch: branch.name, level: "review",
        title: "Recurring " + pattern.label.toLowerCase() + " signal",
        detail: pattern.visits + " no-purchase visits were recorded across " + pattern.days + " separate days in this branch.",
        action: pattern.id === "stock" ? "Review the unavailable-item reports for this branch." : "Review the recorded price concerns and available alternatives.",
      }));
      if (branch.partialPurchaseStockGaps >= 2 && branch.partialPurchaseStockGapDays >= 2) alerts.push({
        id: "partial-" + branch.id, branch: branch.name, level: "review", title: "Repeated purchases with stock gaps",
        detail: branch.partialPurchaseStockGaps + " purchases included an unavailable-item flag across " + branch.partialPurchaseStockGapDays + " days.",
        action: "Review which requested items were unavailable during otherwise completed purchases.",
      });
    });
    if (previousPeriodComplete) historicalBranchMonitoring.filter((item) => item.needsReview).forEach((item) => alerts.push({
      id: "history-" + item.id, branch: item.name, level: "monitor", title: "Historical performance changed",
      detail: [item.volumeReview ? "Visit volume changed by " + (item.visitChange! > 0 ? "+" : "") + item.visitChange + "%" : "", item.conversionReview ? "Conversion changed by " + (item.conversionDelta > 0 ? "+" : "") + item.conversionDelta + " percentage points" : ""].filter(Boolean).join(". ") + ".",
      action: "Check recording coverage and branch operating context before deciding what action to take.",
    }));
    const rank = { action: 0, review: 1, monitor: 2 };
    return alerts.sort((a, b) => rank[a.level] - rank[b.level] || a.branch.localeCompare(b.branch));
  }, [pendingAlertItems, selectedBranchId, branches, operationalPatternStats, previousPeriodComplete, historicalBranchMonitoring]);

  const managementAlertRollup = useMemo(() => {
    const grouped = new Map<string, typeof managementAlerts>();
    managementAlerts.forEach((alert) => {
      const items = grouped.get(alert.branch) ?? [];
      items.push(alert);
      grouped.set(alert.branch, items);
    });
    return Array.from(grouped.entries()).map(([branch, alerts]) => ({
      branch,
      alerts,
      actionCount: alerts.filter((alert) => alert.level === "action").length,
      reviewCount: alerts.filter((alert) => alert.level === "review").length,
      monitorCount: alerts.filter((alert) => alert.level === "monitor").length,
    }));
  }, [managementAlerts]);
  const managementAlertCounts = {
    action: managementAlerts.filter((alert) => alert.level === "action").length,
    review: managementAlerts.filter((alert) => alert.level === "review").length,
    monitor: managementAlerts.filter((alert) => alert.level === "monitor").length,
  };

  const overviewDynamicInsights = analysisVisits.length === 0
    ? ["No visits were recorded in this date range for the selected branch scope. There is not enough information to describe purchasing or customer activity yet."]
    : [
        `${scopeLabel}, ${noPurchase} out of ${analysisVisits.length} recorded visits ended without a purchase. That means ${noPurchaseRate}% of recorded visits did not result in a purchase. The branch-by-branch breakdown below shows where this happened most often.`,
        ...(selectedBranchId === "all"
          ? branchStats.filter((branch) => branch.total > 0).map((branch) => {
              const reasons = branchReasonSummary.find((item) => item.id === branch.id);
              const leadingReason = reasons?.topReason;
              return `${branch.name}: ${branch.noPurchase} of ${branch.total} visits ended without a purchase. ${leadingReason ? `The most common recorded reason was ${leadingReason.reason.toLowerCase()}, reported ${leadingReason.count} times.` : "No reason was recorded for these visits."}`;
            })
          : (() => {
              const branch = branchStats[0];
              const reasons = branchReasonSummary.find((item) => item.id === branch?.id);
              return branch ? [`${branch.name}: ${branch.purchases} of ${branch.total} visits resulted in purchases, while ${branch.noPurchase} ended without a purchase. ${reasons?.topReason ? `The most common reason customers gave was ${reasons.topReason.reason.toLowerCase()} (${reasons.topReason.count} visits).` : "There is no recorded reason to explain the no-purchase visits."}`] : [];
            })()),
        topBranch
          ? `${topBranch.name} had the highest purchase rate among branches with at least ${MIN_BRANCH_SAMPLE} recorded visits. ${topBranch.purchases} of ${topBranch.resolved} visits resulted in purchases, giving a purchase rate of ${topBranch.conversion}%.`
          : `No branch reached ${MIN_BRANCH_SAMPLE} recorded visits, so the report cannot confidently identify a branch with the strongest purchase rate.`
      ];
  const branchDynamicInsights = branchStats.length === 0 || branchStats.every((item) => item.total === 0)
    ? ["No visits were recorded at any branch in this reporting period. There is no branch activity to compare."]
    : branchStats.filter((branch) => branch.total > 0).map((branch) => {
        const reasons = branchReasonSummary.find((item) => item.id === branch.id);
        const leadingReason = reasons?.topReason;
        const conversionText = `${branch.purchases} of ${branch.total} visits resulted in purchases (${branch.conversion}%). ${branch.noPurchase} customers left without buying anything.`;
        const reasonText = leadingReason
          ? ` The most common reason given at ${branch.name} was ${leadingReason.reason.toLowerCase()}, recorded ${leadingReason.count} times out of ${branch.noPurchase} no-purchase visits.`
          : " No no-purchase reasons were recorded for this branch.";
        const action = reasons?.stockCount && reasons.stockCount >= (reasons?.priceCount ?? 0)
          ? ` Management should first review the unavailable-item reports from ${branch.name} and check which requested items appear repeatedly.`
          : reasons?.priceCount
            ? ` Management should review the price concerns recorded at ${branch.name} and check whether suitable lower-cost alternatives are available.`
            : leadingReason?.reason === "Not recorded"
              ? ` Staff should record a reason whenever a customer leaves without buying, so management can identify the cause at ${branch.name}.`
              : "";
        return `${branch.name}: ${conversionText}${reasonText}${action}`;
      });
  if (branchStats.some((branch) => branch.total === 0)) {
    branchDynamicInsights.push("Some branches had no recorded visits in this period. This may mean the branch was closed or that visits were not entered. The report cannot tell which explanation is correct.");
  }
  const trendDynamicInsights = analysisVisits.length === 0
    ? ["No visits were recorded in this reporting period, so there are no daily or hourly activity patterns to explain."]
    : [
        busiestDay
          ? `${busiestDay.date} was the busiest completed day, with ${busiestDay.total} visits recorded across the selected branch scope. ${busiestDayBranchStats.map((branch) => `${branch.name} recorded ${branch.total}`).join(", ")}. This shows when staff entered the most visit records, not necessarily when the most customers arrived.`
          : "There are no completed days with recorded visits in this period, so a busiest day cannot be identified.",
        peakHour
          ? `${peakHour.label} was the busiest qualifying record-entry time, with ${peakHour.total} visits saved. ${branchHourlyPeaks.length ? branchHourlyPeaks.sort((a, b) => b.peakCount - a.peakCount).map((branch) => `${branch.name}: busiest at ${branch.peakHour?.label ?? "an unknown hour"} (${branch.peakCount} records)`).join(". ") : ""}. These are the times staff saved records, not confirmed customer arrival times.`
          : "No qualifying record-entry hour had enough saved visits to identify a clear peak. Batch entries and records before opening are excluded from the hourly chart.",
        `${activeDays.length} completed days had at least one recorded visit. Across those active days, the average was ${averageDailyFootfall.toFixed(1)} visits per day. Days with no records are excluded, so this average should not be read as the average for every calendar day.`,
        ...(branchDailyPeaks.length > 1
          ? branchDailyPeaks.map((branch) => `${branch.name}: the busiest completed day was ${branch.peakDay?.date}, when ${branch.peakDay?.total} visits were recorded.`)
          : [])
      ];
  const reasonDynamicInsights = noPurchase === 0
    ? ["No customers were recorded as leaving without a purchase in this period. There are no no-purchase reasons to investigate."]
    : [
        reasonStats[0]
          ? `The most common reason customers left without buying was "${reasonStats[0].reason}". It was recorded ${reasonStats[0].count} times out of ${noPurchase} no-purchase visits (${percent(reasonStats[0].count, noPurchase)}%). This is the first issue management should review.`
          : "No reasons were saved for the no-purchase visits, so the cause cannot be identified from Footlytics records.",
        ...branchReasonSummary.filter((branch) => branch.total > 0).map((branch) => {
          if (!branch.topReason) return `${branch.name}: customers left without buying, but no reason was recorded. Staff should select the reason at the time of entry so management can investigate.`;
          const action = branch.stockCount > 0 && branch.stockCount >= branch.priceCount
            ? `Review the unavailable-item reports from ${branch.name} and check which items are repeatedly requested.`
            : branch.priceCount > 0
              ? `Review the price concerns recorded at ${branch.name} and check whether suitable lower-cost alternatives are available.`
              : branch.intentCount > 0
                ? `Review how product information and counselling are provided at ${branch.name}. The records show customer enquiries or decisions to buy later, but do not show whether those customers returned.`
                : `Review the recorded reasons at ${branch.name} and decide whether a change in the branch process could reduce them.`;
          return `${branch.name}: ${branch.total} customers left without buying. The leading reason was ${branch.topReason.reason.toLowerCase()} (${branch.topReason.count} visits). ${action}`;
        }),
        stockRelatedNoPurchase + priceRelatedNoPurchase > 0
          ? `Across the selected branches, ${stockRelatedNoPurchase} no-purchase visits were linked to unavailable items (${percent(stockRelatedNoPurchase, noPurchase)}% of no-purchase visits), while ${priceRelatedNoPurchase} were linked to price being too high (${percent(priceRelatedNoPurchase, noPurchase)}%). These figures show how often each issue was recorded, not the money lost.`
          : "No unavailable-item or high-price reasons were recorded among no-purchase visits in this period.",
        missingReasonCount > 0
          ? `${missingReasonCount} no-purchase visits have no saved reason. This makes it harder to know why those customers did not buy. Staff should record the reason whenever possible.`
          : "A reason was saved for every no-purchase visit in this period."
      ];
  const downloadAnalysisPdf = async (fullReport = false) => {
    const { jsPDF } = await import("jspdf");
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 15;
    const contentWidth = pageWidth - margin * 2;
    let y = 48;
    const green: [number, number, number] = [23, 77, 59];
    const muted: [number, number, number] = [105, 123, 111];
    let currentChapter = "Report introduction";
    const pageChapters = [currentChapter];
    const ensure = (space: number) => { if (y + space > pageHeight - 16) { doc.addPage(); pageChapters.push(currentChapter); y = 18; } };
    const section = (label: string) => {
      ensure(13); doc.setFont("helvetica", "bold"); doc.setFontSize(12); doc.setTextColor(green[0], green[1], green[2]);
      doc.text(label, margin, y); y += 3; doc.setDrawColor(216, 230, 219); doc.line(margin, y, pageWidth - margin, y); y += 7;
    };
    const chapter = (number: string, title: string, description: string) => {
      currentChapter = title;
      if (!fullReport) { pageChapters[doc.getNumberOfPages() - 1] = title; section(title); return; }
      doc.addPage();
      pageChapters.push(currentChapter);
      y = 22;
      const palette: Record<string, [number, number, number]> = {
        "01": [23, 77, 59], "02": [40, 91, 139], "03": [180, 104, 43], "04": [112, 76, 145],
      };
      const color = palette[number] || green;
      doc.setFillColor(color[0], color[1], color[2]);
      doc.roundedRect(margin, y, contentWidth, 43, 3, 3, "F");
      doc.setTextColor(255, 255, 255);
      doc.setFont("helvetica", "bold"); doc.setFontSize(8);
      doc.text("SECTION " + number + " OF 04", margin + 8, y + 10);
      doc.setFontSize(20); doc.text(title, margin + 8, y + 22);
      doc.setFont("helvetica", "normal"); doc.setFontSize(8);
      const descriptionLines = doc.splitTextToSize(description, contentWidth - 16);
      doc.text(descriptionLines.slice(0, 2), margin + 8, y + 31);
      y += 55;
    };
    const note = (value: string) => {
      doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(53, 76, 61);
      const wrapped = doc.splitTextToSize(value, contentWidth);
      ensure(wrapped.length * 4 + 5);
      doc.text(wrapped, margin, y);
      y += wrapped.length * 4 + 4;
    };
    const line = (label: string, value: string) => {
      ensure(8); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(muted[0], muted[1], muted[2]); doc.text(label, margin, y);
      doc.setFont("helvetica", "bold"); doc.setTextColor(39, 66, 49); doc.text(value, pageWidth - margin, y, { align: "right" }); y += 7;
    };

    const pie = (items: { label: string; value: number; color: [number, number, number] }[], centerValue: string, centerLabel: string) => {
      const total = items.reduce((sum, item) => sum + item.value, 0);
      ensure(61);
      const cx = margin + 28, cy = y + 23, radius = 19;
      if (total > 0) {
        let angle = -Math.PI / 2;
        items.filter(item => item.value > 0).forEach(item => {
          const sweep = item.value / total * Math.PI * 2;
          const steps = Math.max(2, Math.ceil(sweep / (Math.PI / 24)));
          doc.setFillColor(item.color[0], item.color[1], item.color[2]);
          for (let step = 0; step < steps; step++) {
            const a1 = angle + sweep * step / steps, a2 = angle + sweep * (step + 1) / steps;
            doc.triangle(cx, cy, cx + Math.cos(a1) * radius, cy + Math.sin(a1) * radius, cx + Math.cos(a2) * radius, cy + Math.sin(a2) * radius, "F");
          }
          angle += sweep;
        });
      } else { doc.setDrawColor(220, 228, 222); doc.circle(cx, cy, radius, "S"); }
      doc.setFillColor(255, 255, 255); doc.circle(cx, cy, 10.5, "F");
      doc.setFont("helvetica", "bold"); doc.setFontSize(11); doc.setTextColor(39, 66, 49); doc.text(centerValue, cx, cy - 1, { align: "center" });
      doc.setFont("helvetica", "normal"); doc.setFontSize(6); doc.setTextColor(muted[0], muted[1], muted[2]); doc.text(centerLabel, cx, cy + 4, { align: "center" });
      const legendX = margin + 62; let legendY = y + 8;
      items.forEach(item => {
        doc.setFillColor(item.color[0], item.color[1], item.color[2]); doc.circle(legendX, legendY - 1, 1.7, "F");
        doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(53, 76, 61); doc.text(item.label, legendX + 5, legendY);
        doc.setFont("helvetica", "bold"); doc.setTextColor(39, 66, 49); doc.text(item.value.toLocaleString() + " · " + percent(item.value, total) + "%", pageWidth - margin, legendY, { align: "right" });
        legendY += 9;
      });
      y += 56;
    };
    const bars = (items: {label:string;value:number;color?:[number,number,number]}[]) => {
      const max = Math.max(1, ...items.map(item => item.value));
      items.forEach(item => {
        ensure(10); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(53, 76, 61);
        const label = doc.splitTextToSize(item.label, contentWidth * 0.48)[0] || item.label;
        doc.text(label, margin, y + 2.5);
        const x = margin + contentWidth * 0.51; const track = contentWidth * 0.35;
        doc.setFillColor(238, 243, 239); doc.roundedRect(x, y - 1, track, 4, 1.5, 1.5, "F");
        const color = item.color || [43, 139, 91]; doc.setFillColor(color[0], color[1], color[2]);
        if (item.value > 0) doc.roundedRect(x, y - 1, Math.max(1, track * item.value / max), 4, 1.5, 1.5, "F");
        doc.setFont("helvetica", "bold"); doc.setTextColor(39, 66, 49); doc.text(String(item.value), pageWidth - margin, y + 2.5, { align: "right" }); y += 9;
      });
      y += 2;
    };
    doc.setFillColor(23, 77, 59); doc.rect(0, 0, pageWidth, 40, "F");
    doc.setTextColor(255, 255, 255); doc.setFont("helvetica", "bold"); doc.setFontSize(22); doc.text("FOOTLYTICS", margin, 15);
    doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.text("PHARMACY FOOTFALL INTELLIGENCE", margin, 22);
    doc.setFont("helvetica", "bold"); doc.setFontSize(12); doc.text(fullReport ? "Complete analytics report" : (TABS.find(tab => tab.id === activeTab)?.label || "Analysis") + " report", margin, 30);
    doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.text(startDate + " to " + analysisEndDate + " | " + (selectedBranchId === "all" ? "All branches combined" : (analysisBranches[0]?.name || "Selected branch")), margin, 36);
    doc.setFontSize(8); doc.setTextColor(muted[0], muted[1], muted[2]); doc.text("Prepared from saved records. Comparisons are descriptive, not causal.", margin, y); y += 10;
    line("Generated", new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" }).format(new Date()));
    note("Data source: Footlytics records only. This report does not connect to or import data from the pharmacy sales or inventory platform.");
    line("Current day", includeToday && endDate === today ? "Included in current totals and daily trend; excluded from comparisons and daily averages" : "Excluded from current reporting period");
    line("Opening schedule", "Mon-Sat 8:00 AM · Sunday 2:00 PM");
    line("Hourly analysis", "Individual record-entry timestamps only. Batch entries are excluded. These are not confirmed customer arrival times.");
    line("Batch-entered records excluded", String(hourlyAnalysis.batchExcluded));
    line("Before-opening records excluded", String(hourlyAnalysis.beforeOpeningExcluded));
    line("Invalid timestamps excluded", String(hourlyAnalysis.invalidTimestampExcluded));
    if (fullReport || activeTab === "overview") {
      chapter("01", "Overview", "A high-level view of visits, purchase outcomes, weekday patterns and the main performance signals.");
      if (["kpi-visits","kpi-purchases","kpi-no-purchase","kpi-conversion","kpi-unavailable"].some(isVisible)) {
        section("Performance at a glance");
        if (isVisible("kpi-visits")) line("Total visits", analysisVisits.length.toLocaleString());
        if (isVisible("kpi-purchases")) line("Purchases", purchases.toLocaleString());
        if (isVisible("kpi-no-purchase")) line("No-purchase visits", noPurchase.toLocaleString());
        if (isVisible("kpi-conversion")) line("Purchase conversion", conversion + "%");
        if (isVisible("kpi-unavailable")) line("Unavailable-item requests", unavailableRequests.toLocaleString());
      }
      if (isVisible("outcomes")) { section("Outcome distribution"); pie([{label:"Purchased",value:purchases,color:[35,135,91]},{label:"No purchase",value:noPurchase,color:[226,123,72]}], analysisVisits.length.toLocaleString(), "Total visits"); }
      if (isVisible("weekday")) { section("Average visits by weekday"); bars(weekdayStats.map(day => ({label:day.label + " · " + day.occurrences + " days",value:Number(day.average.toFixed(1))}))); }
      if (isVisible("branch-snapshot")) { section("Branch snapshot"); bars(branchStats.map(item => ({label:item.name + " · " + item.conversion + "% conversion",value:item.total}))); }
      if (isVisible("insights")) { section("Quick insights"); line("Purchase conversion", conversion + "%"); line("No-purchase rate", noPurchaseRate + "%"); line("No-purchase share of all visits", noPurchaseShare + "%"); }
      section("Management alerts rollup");
      line("Alert scope", "Alerts use the selected date range and branch filter. Pending reports older than seven days are action prompts. Recurring patterns and historical changes are review prompts, not proof of cause.");
      line("Total alerts", String(managementAlerts.length));
      line("Action needed · Review suggested · Monitor", managementAlertCounts.action + " · " + managementAlertCounts.review + " · " + managementAlertCounts.monitor);
      if (managementAlertRollup.length === 0) line("Status", "No management alerts met the current evidence thresholds for this selection.");
      managementAlertRollup.forEach((group) => {
        section(group.branch + " · " + group.alerts.length + " alerts");
        line("Alert levels", group.actionCount + " action · " + group.reviewCount + " review · " + group.monitorCount + " monitor");
        group.alerts.forEach((alert) => {
          line(alert.level.toUpperCase(), alert.title);
          line("Evidence", alert.detail);
          note("Suggested action: " + alert.action);
        });
      });
      section("Recurring operational patterns");
      line("Method", "A reason is labelled recurring only when it appears on at least two distinct recorded days. This is descriptive, not statistical proof.");
      operationalPatternStats.forEach((branch) => {
        line(branch.name, branch.total + " visits across " + branch.activeDays + " recorded days");
        branch.categories.forEach((pattern) => {
          line(pattern.label, pattern.visits + " no-purchase visits across " + pattern.days + " days · " + pattern.status);
        });
        line("Purchases with stock gaps", branch.partialPurchaseStockGaps + " visits across " + branch.partialPurchaseStockGapDays + " days · " + branch.partialPurchaseStatus);
        note(branch.categories.some((item) => item.id === "stock" && item.days >= 2)
          ? "Management action: review unavailable-item reports at " + branch.name + " and check whether stock barriers recur across separate days."
          : branch.categories.some((item) => item.id === "price" && item.days >= 2)
            ? "Management action: review price concerns at " + branch.name + " across the reported days and consider suitable alternatives."
            : branch.categories.some((item) => item.id === "unrecorded")
              ? "Management action: improve reason capture at " + branch.name + "."
              : "Management action: continue monitoring. Current records do not establish a repeated issue across multiple days.");
      });
      if (isVisible("sales-opportunities")) {
        section("Sales opportunity signals");
        line("Stock-related no-purchase visits", stockRelatedNoPurchase + " / " + noPurchaseVisits.length);
        line("Price-related no-purchase visits", priceRelatedNoPurchase + " / " + noPurchaseVisits.length);
        line("Purchases with a stock gap", partialPurchaseStockGaps + " / " + purchases);
        line("Customer-intent no-purchase visits", customerIntentNoPurchase + " / " + noPurchaseVisits.length);
        section("Opportunity interpretation"); salesOpportunityInsights.forEach(note);
      }
      if (topBranch) line("Highest branch conversion", topBranch.name + " · " + topBranch.conversion + "%");
      section("Historical performance monitoring");
      if (!previousPeriodComplete) {
        line("Comparison status", "Unavailable. The full previous period is incomplete or predates the operational start date.");
      } else {
        line("Overall visit change", previousVisits.length ? overallVisitDelta + " visits (" + (overallVisitChange! > 0 ? "+" : "") + overallVisitChange + "%)" : "No previous-period visit baseline");
        line("Overall conversion change", overallSampleSufficient ? (overallConversionDelta > 0 ? "+" : "") + overallConversionDelta + " percentage points" : "Insufficient visits in one or both periods");
        line("Overall review signal", overallVolumeReview || overallConversionReview ? [overallVolumeReview ? "visit volume changed substantially" : "", overallConversionReview ? "conversion changed by at least 10 pp" : ""].filter(Boolean).join("; ") : overallSampleSufficient ? "No overall change crossed the review thresholds" : "Insufficient sample for review signals");
        historicalBranchMonitoring.forEach(item => {
          line(item.name, item.total + " current vs " + item.previousTotal + " previous visits; conversion " + item.conversion + "% vs " + item.previousConversion + "%");
          if (item.needsReview) line(item.name + " review signal", [item.volumeReview ? "visit volume changed by " + (item.visitChange! > 0 ? "+" : "") + item.visitChange + "%" : "", item.conversionReview ? "conversion changed by " + (item.conversionDelta > 0 ? "+" : "") + item.conversionDelta + " pp" : ""].filter(Boolean).join("; "));
        });
        line("Interpretation", "Review signals flag large descriptive changes, not statistically proven anomalies or causes.");
      }
      section("Data-driven interpretation"); overviewDynamicInsights.forEach(note);
    }
    if (fullReport || activeTab === "branches") {
      chapter("02", "Branches", "A branch-by-branch comparison of footfall, purchase outcomes, conversion and recording coverage.");
      if (isVisible("branch-kpis")) {
        section("Branch summary metrics"); line("Branches included", String(branchStats.length));
        line("Branches with visits", String(branchStats.filter(item => item.total > 0).length));
        line("Highest footfall branch", busiestBranch ? busiestBranch.name + " · " + busiestBranch.total + " visits" : "No data");
        line("Highest branch conversion", topBranch ? topBranch.name + " · " + topBranch.conversion + "%" : "No data");
        line("Lowest active branch conversion", lowestConversionBranch ? lowestConversionBranch.name + " · " + lowestConversionBranch.conversion + "%" : "No data");
        line("Most no-purchase visits", mostNoPurchaseBranch ? mostNoPurchaseBranch.name + " · " + mostNoPurchaseBranch.noPurchase : "No data");
        line("Most unavailable-item requests", mostUnavailableBranch ? mostUnavailableBranch.name + " · " + mostUnavailableBranch.unavailable : "No data");
      }
      if (isVisible("branch-opportunities")) {
        section("Branch opportunity signals");
        branchOpportunityStats.forEach(item => {
          line(item.name + " · no-purchase visits", item.noPurchase + " of " + item.total);
          line("Stock-related no-purchases", item.stockNoPurchase + " (" + item.stockNoPurchaseRate + "% of no-purchase visits)");
          line("Price-related no-purchases", item.priceNoPurchase + " (" + item.priceNoPurchaseRate + "% of no-purchase visits)");
          line("Purchases with stock gaps", String(item.partialPurchaseStockGaps));
          line("Reason capture coverage", item.reasonCoverage + "% · " + item.unrecordedReasons + " not recorded");
          note(item.action + (item.total > 0 && item.total < MIN_BRANCH_SAMPLE ? " Limited sample. Treat this as an early signal." : ""));
        });
      }
      if (isVisible("branch-recording")) {
        section("Branch recording activity");
        branchRecordingStats.forEach(item => line(item.name, item.recordedDays + " of " + item.completedDays + " completed calendar days had records"));
        line("Interpretation", "A day without records may reflect closure or missing entry, not necessarily low footfall.");
      }
      if (isVisible("branch-performance")) { section("Branch performance"); bars(branchStats.map(item => ({label:item.name + " · " + item.conversion + "% conversion",value:item.total}))); }
      if (isVisible("branch-performance")) {
         branchStats.forEach(item => line(item.name + " · purchases / no purchase", item.purchases + " / " + item.noPurchase));
         section("Branch comparison · current vs previous period");
         if (previousPeriodComplete) branchStats.forEach(item => {
           const previousCount = previousVisits.filter(visit => visit.branch_id === item.id).length;
           const delta = item.total - previousCount;
           line(item.name, item.total + " current vs " + previousCount + " previous visits (" + (delta > 0 ? "+" : "") + delta + ")");
         });
         else line("Previous period", "Unavailable because the full baseline is incomplete or predates the operational start date");
       }
       section("Data-driven interpretation"); branchDynamicInsights.forEach(note);
    }
    if (fullReport || activeTab === "trends") {
      chapter("03", "Trends", "Daily and weekday patterns, average activity and record-entry times across the selected reporting period.");
      if (isVisible("daily-trend")) { section("Daily visits"); bars(dailyStats.filter(day => day.total > 0).map(day => ({label:day.date,value:day.total}))); }
       if (isVisible("period-daily-chart")) {
         section("Daily visits · current vs previous period");
         if (previousPeriodComplete) periodDailyComparison.forEach(day => line("Day " + day.index, day.current + " current / " + day.previous + " previous visits"));
         else line("Previous period", "Daily comparison unavailable because the full baseline is incomplete or predates 14 October 2026");
       }
       if (isVisible("weekday-outcomes")) {
         section("Visit outcomes by weekday");
         weekdayStats.forEach(day => line(day.label + " · " + day.occurrences + " completed days", day.purchases + " purchases / " + day.noPurchase + " no purchase · " + percent(day.purchases, day.total) + "% conversion"));
       }
      if (isVisible("weekday-conversion")) { section("Purchase conversion by weekday"); bars(weekdayStats.map(day => ({label:day.label + " · " + day.occurrences + " days",value:percent(day.purchases,day.purchases+day.noPurchase)}))); }
      if (isVisible("daily-averages")) { section("Daily averages and peak days"); line("Average on recorded days", averageDailyFootfall.toFixed(1) + " visits");
      line("Busiest recorded day", busiestDay ? busiestDay.date + " · " + busiestDay.total + " visits" : "No data");
      line("Quietest recorded day", quietestRecordedDay ? quietestRecordedDay.date + " · " + quietestRecordedDay.total + " visits" : "No data");
      line("Days with visits", String(activeDays.length)); }
      if (isVisible("hourly")) {
        section("Busy hours · Lagos time");
        bars(busyHourStats.filter(hour => hour.total > 0).map(hour => ({label:hour.label + " · " + percent(hour.purchases, hour.total) + "% purchase conversion",value:hour.total,color:[226,123,72]})));
        line("Peak hour", peakHour ? peakHour.label + " · " + peakHour.total + " visits" : "No timestamped visits");
        line("Highest hourly conversion", [...busyHourStats].filter(hour => hour.total > 0).sort((a, b) => percent(b.purchases, b.total) - percent(a.purchases, a.total))[0]?.label ?? "No data");
        busyHourStats.filter(hour => hour.total > 0).forEach(hour => line(hour.label + " outcome split", hour.purchases + " purchases / " + hour.noPurchase + " no purchase · " + percent(hour.purchases, hour.total) + "% conversion"));
         line("Hourly interpretation", "Conversion is based on record-entry hour, not customer arrival time. Treat small hourly samples cautiously.");
      }
       section("Data-driven interpretation"); trendDynamicInsights.forEach(note);
    }
    if (fullReport || activeTab === "reasons") {
      chapter("04", "Reasons", "The recorded reasons behind no-purchase visits, grouped into practical areas for pharmacy management action.");
      if (isVisible("reason-kpis")) {
        section("Reason summary metrics"); line("No-purchase visits", noPurchase.toLocaleString());
        line("Reason categories", String(reasonStats.length)); line("Most frequent reason", reasonStats[0] ? reasonStats[0].reason + " · " + reasonStats[0].count + " visits" : "No data");
        line("Stock-related no-purchase rate", stockRelatedNoPurchaseRate + "% (" + stockRelatedNoPurchase + " / " + analysisVisits.length + " visits)");
        line("Price-related no-purchase rate", priceRelatedNoPurchaseRate + "% (" + priceRelatedNoPurchase + " / " + analysisVisits.length + " visits)");
        reasonGroupStats.forEach(group => { line(group.label + " · " + group.count + " visits", group.action); });
      }
      if (isVisible("reason-breakdown")) {
         section("Operational action groups");
         const reasonPieColors: [number, number, number][] = [[35,135,91],[226,123,72],[123,131,216],[135,147,138]];
         pie(reasonGroupStats.map((group, index) => ({ label:group.label, value:group.count, color:reasonPieColors[index] })), noPurchase.toLocaleString(), "No-purchase");
       }
       if (isVisible("reason-breakdown")) section("No-purchase reasons");
      const colors: [number,number,number][] = [[226,123,72],[123,131,216],[35,149,168],[200,94,145],[123,155,69],[186,138,56]];
      if (isVisible("reason-breakdown")) bars(reasonStats.map((item,index) => ({label:item.reason + " · " + percent(item.count,noPurchase) + "%",value:item.count,color:colors[index % colors.length]})));
      if (isVisible("reason-branches")) section("Reasons by branch");
      if (isVisible("reason-branches")) reasonBranchStats.forEach(branch => { line(branch.name, branch.total + " no-purchase visits"); bars(branch.reasons.slice(0,5).map((item,index) => ({label:item.reason,value:item.count,color:colors[index % colors.length]}))); });
       section("Data-driven interpretation"); reasonDynamicInsights.forEach(note);
    }
    const pages = doc.getNumberOfPages();
    for (let page = 1; page <= pages; page++) {
      doc.setPage(page); doc.setDrawColor(222, 232, 224); doc.line(margin, pageHeight - 11, pageWidth - margin, pageHeight - 11);
      doc.setFont("helvetica", "normal"); doc.setFontSize(7); doc.setTextColor(muted[0], muted[1], muted[2]);
      doc.text("FOOTLYTICS · " + (pageChapters[page - 1] || "ANALYTICS").toUpperCase(), margin, pageHeight - 6); doc.text("Page " + page + " of " + pages, pageWidth - margin, pageHeight - 6, { align: "right" });
    }
    doc.save("Footlytics-" + (fullReport ? "Complete-Analytics" : activeTab) + "-" + startDate + "-to-" + analysisEndDate + ".pdf");
  };

  return (
    <section className="panel admin-analytics-panel" id="admin-analytics" aria-labelledby="admin-analytics-title">
      <div className="panel-heading">
        <div><p className="eyebrow">ADMIN WORKSPACE</p><h2 id="admin-analytics-title"><BarChart3 size={20} /> Analysis &amp; analytics</h2></div>
        <span className="date-pill">{selectedBranchId === "all" ? "Combined analysis" : analysisBranches[0]?.name ?? "Single branch"}</span>
      </div>
      <p className="panel-description">Explore pharmacy performance using saved visit records. Choose one branch or combine all branches, adjust the reporting dates, and explore the interactive summaries. This workspace is read-only.</p>

      <div className="history-filters analytics-filters">
        <label className="history-date-field analytics-branch-field" htmlFor="analytics-branch"><span><GitCompare size={15} /> Analyze</span>
          <select id="analytics-branch" value={selectedBranchId} onChange={(event) => setSelectedBranchId(event.target.value)}>
            <option value="all">All branches combined</option>
            {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name} only</option>)}
          </select>
        </label>
        <label className="history-date-field" htmlFor="analytics-start"><span><CalendarDays size={15} /> Start date</span>
          <input id="analytics-start" type="date" min={earliest} max={analysisEndDate} value={startDate} onChange={(event) => setStartDate(event.target.value ? laterDate(GO_LIVE_DATE, event.target.value) : "")} />
        </label>
        <label className="history-date-field" htmlFor="analytics-end"><span><CalendarDays size={15} /> End date</span>
          <input id="analytics-end" type="date" min={startDate || earliest} max={today} value={endDate} onChange={(event) => { const nextEnd = event.target.value; setEndDate(nextEnd); if (nextEnd !== today) setIncludeToday(false); setStartDate((current) => current > (nextEnd === today && !includeToday ? shiftDate(today, -1) : nextEnd) ? (nextEnd === today && !includeToday ? shiftDate(today, -1) : nextEnd) : current); }} />
        </label>
        <button type="button" className="secondary-button analytics-refresh" onClick={() => void load()} disabled={loading}><RefreshCw size={14} /> {loading ? "Refreshing…" : "Refresh analysis"}</button>
      </div>
      <label className="analytics-include-today"><input type="checkbox" checked={includeToday} disabled={endDate !== today} onChange={(event) => { setIncludeToday(event.target.checked); if (!event.target.checked && startDate === today) setStartDate(shiftDate(today, -1)); }} /><span>Include today (in progress)</span></label>
      <div className="analytics-date-presets" aria-label="Quick reporting periods">
        <span>Quick range</span>
        {[{ label: "7 days", days: 7 }, { label: "30 days", days: 30 }, { label: "90 days", days: 90 }].map((preset) => <button key={preset.days} type="button" className={startDate === laterDate(GO_LIVE_DATE, shiftDate(analysisEndDate, -(preset.days - 1))) ? "analytics-preset active" : "analytics-preset"} onClick={() => { setEndDate(today); setIncludeToday(false); setStartDate(laterDate(GO_LIVE_DATE, shiftDate(shiftDate(today, -1), -(preset.days - 1)))); }} disabled={loading}>{preset.label}</button>)}
      </div>
      {error && <p className="error-message" role="alert">{error}</p>}
      <div className="analytics-range-row">
        <p className="analytics-range">{loadedRange ? `Reporting period: ${loadedRange}` : "Preparing reporting period…"} · Maximum window: 90 days</p>
        <span className="analytics-record-count">{loading ? "Updating records…" : `${analysisVisits.length.toLocaleString()} visits in view`}</span>
      </div>
      {endDate === today && (includeToday ? <p className="analytics-help analytics-comparison-empty">Current-day visits are included in current totals and daily trends. Period comparisons, weekday averages and daily averages use completed days only.</p> : <p className="analytics-help analytics-comparison-empty">Today is excluded by default because its figures may be incomplete. Turn on Include today to add it to current totals and the daily trend.</p>)}

      <nav className="analytics-tabs" aria-label="Analysis sections">
        {TABS.map((tab) => (
          <button key={tab.id} type="button" className={activeTab === tab.id ? "analytics-tab active" : "analytics-tab"}
            aria-current={activeTab === tab.id ? "page" : undefined}
            onClick={() => setActiveTab(tab.id)}>
            {tab.id === "overview" ? <BarChart3 size={15} /> : tab.id === "branches" ? <GitCompare size={15} /> : tab.id === "trends" ? <TrendingUp size={15} /> : <Search size={15} />}
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>
      <p className="analytics-tab-description">{TABS.find((tab) => tab.id === activeTab)?.description}</p>

      <div className="history-summary analytics-kpis analytics-shared-kpis" aria-label="Key performance metrics">
        {comparisonStats.map((item) => <article className="analytics-shared-kpi" key={item.label}>
          <span className="analytics-shared-kpi-label">{item.label === "Total visits" ? <><Users size={13} /> Total visits</> : item.label}</span>
          <strong>{item.current}{item.percentagePoints ? "%" : ""}</strong>
          <small>{item.baselineAvailable ? `Previous: ${item.previous}${item.percentagePoints ? "%" : ""}` : item.partialBaseline ? `Partial previous: ${item.previous}${item.percentagePoints ? "%" : ""}` : "No previous baseline"}</small>
          <small className={item.baselineAvailable && item.delta > 0 ? "comparison-up" : item.baselineAvailable && item.delta < 0 ? "comparison-down" : ""}>
            {item.baselineAvailable ? item.percentagePoints
              ? `${item.delta > 0 ? "+" : ""}${item.delta} pp change`
              : `${item.delta > 0 ? "+" : ""}${item.delta} change${item.change === null ? "" : ` (${item.change > 0 ? "+" : ""}${item.change}%)`}`
              : item.partialBaseline ? "Partial period, no like-for-like change" : "No previous baseline"}
          </small>
        </article>)}
      </div>

      <details className="analytics-customise-panel">
        <summary><span><strong>Customise view</strong><small>Choose exactly which data to display in this section</small></span><span className="analytics-customise-count">{sectionOptions[activeTab].filter((item) => isVisible(item.id)).length} of {sectionOptions[activeTab].length} selected</span></summary>
        <div className="analytics-customise-tools">
          <button type="button" onClick={() => setAllCurrent(true)}>Select all</button>
          <button type="button" onClick={() => setAllCurrent(false)}>Clear all</button>
        </div>
        <div className="analytics-customise-options">
          {sectionOptions[activeTab].map((item) => <label key={item.id} className="analytics-customise-option">
            <input type="checkbox" checked={isVisible(item.id)} onChange={(event) => toggleData(item.id, event.target.checked)} />
            <span>{item.label}</span>
          </label>)}
        </div>
      </details>


      {activeTab === "overview" && (
        <div className="analytics-tab-content">
          <section className="analytics-subpanel analytics-dynamic-insights"><h3>What the data suggests</h3><p className="analytics-help">These observations update with the selected dates, branch and saved visit records.</p><ul className="analytics-insight-list">{overviewDynamicInsights.map((insight, index) => <li key={index}>{insight}</li>)}</ul></section>
          <section className="analytics-subpanel analytics-historical-monitoring">
            <h3><GitCompare size={16} /> Historical performance monitoring</h3>
            <p className="analytics-help">Compares the completed days in the selected period with the same number of days immediately before it. The comparison is available only when the full previous period falls after Footlytics' operational start date. Review signals are descriptive prompts, not statistical proof.</p>
            {!previousPeriodComplete ? (
              <p className="analytics-monitoring-status">A complete previous-period baseline isn't available for these dates. Choose a later reporting range to enable a like-for-like comparison.</p>
            ) : (
              <>
                <div className="analytics-monitoring-summary">
                  <article><span>Visit volume</span><strong>{previousVisits.length ? (overallVisitDelta > 0 ? "+" : "") + overallVisitDelta : "No baseline"}</strong><small>{overallVisitChange === null ? "No previous visit baseline" : (overallVisitChange > 0 ? "+" : "") + overallVisitChange + "% compared with previous period"}</small></article>
                  <article><span>Purchase conversion</span><strong>{overallSampleSufficient ? (overallConversionDelta > 0 ? "+" : "") + overallConversionDelta + " pp" : "Insufficient data"}</strong><small>{comparisonResolved} current visits, {previousResolved} previous visits</small></article>
                  <article><span>Overall review signal</span><strong>{overallSampleSufficient ? overallVolumeReview || overallConversionReview ? "Review" : "None" : "Limited data"}</strong><small>{overallVolumeReview ? "Visit volume changed substantially. " : ""}{overallConversionReview ? "Conversion changed by at least 10 percentage points." : "Based on the current comparison thresholds."}</small></article>
                </div>
                <div className="analytics-monitoring-branches">
                  {historicalBranchMonitoring.map((item) => (
                    <article key={item.id}>
                      <div className="analytics-row-label"><strong>{item.name}</strong><span>{item.total} current / {item.previousTotal} previous visits</span></div>
                      <div className="analytics-monitoring-values">
                        <span>Visit change <strong>{item.previousTotal === 0 ? "No previous baseline" : (item.visitDelta > 0 ? "+" : "") + item.visitDelta + " (" + (item.visitChange! > 0 ? "+" : "") + item.visitChange + "%)"}</strong></span>
                        <span>Conversion <strong>{item.conversion}% vs {item.previousConversion}%</strong></span>
                      </div>
                      {!item.sampleSufficient
                        ? <small>Limited sample. At least {MIN_MONITOR_PERIOD_VISITS} visits in each period are needed to generate review signals.</small>
                        : item.needsReview
                          ? <small className="analytics-monitoring-review">Review suggested: {[item.volumeReview ? "visit volume changed substantially" : "", item.conversionReview ? "conversion changed by at least 10 percentage points" : ""].filter(Boolean).join(" and ")}.</small>
                          : <small>No large change crossed the current review thresholds.</small>}
                    </article>
                  ))}
                </div>
                <p className="analytics-help">Review thresholds are initial operational settings, not validated statistical significance limits. A change can reflect recording gaps, operating conditions or genuine customer behaviour.</p>
              </>
            )}
          </section>
          <section className="analytics-subpanel analytics-management-alerts">
            <h3><AlertTriangle size={16} /> Management alerts <span className="analytics-alert-count">{managementAlerts.length}</span></h3>
            <p className="analytics-help">A consolidated view of prompts from the selected Footlytics records. Expand the rollup, then open a branch to review its alerts and suggested actions.</p>
            {managementAlerts.length === 0
              ? <p className="analytics-alert-empty">No alerts met the current evidence thresholds for this date range and branch selection.</p>
              : <details className="analytics-alert-rollup">
                  <summary className="analytics-alert-rollup-summary">
                    <span><strong>{managementAlerts.length} alerts across {managementAlertRollup.length} {managementAlertRollup.length === 1 ? "branch or group" : "branches or groups"}</strong><small>Expand to view branch-level details</small></span>
                    <span className="analytics-alert-rollup-counts">
                      <span className="analytics-alert-level-action">{managementAlertCounts.action} action</span>
                      <span className="analytics-alert-level-review">{managementAlertCounts.review} review</span>
                      <span className="analytics-alert-level-monitor">{managementAlertCounts.monitor} monitor</span>
                    </span>
                  </summary>
                  <div className="analytics-alert-branch-list">
                    {managementAlertRollup.map((group) => (
                      <details className="analytics-alert-branch" key={group.branch}>
                        <summary>
                          <span><strong>{group.branch}</strong><small>{group.alerts.length} {group.alerts.length === 1 ? "alert" : "alerts"}</small></span>
                          <span className="analytics-alert-rollup-counts">
                            {group.actionCount > 0 && <span className="analytics-alert-level-action">{group.actionCount} action</span>}
                            {group.reviewCount > 0 && <span className="analytics-alert-level-review">{group.reviewCount} review</span>}
                            {group.monitorCount > 0 && <span className="analytics-alert-level-monitor">{group.monitorCount} monitor</span>}
                          </span>
                        </summary>
                        <div className="analytics-alert-list">
                          {group.alerts.map((alert) => (
                            <article className={"analytics-alert-card analytics-alert-" + alert.level} key={alert.id}>
                              <div className="analytics-alert-heading"><span>{alert.level === "action" ? "Action needed" : alert.level === "review" ? "Review suggested" : "Monitor"}</span></div>
                              <h4>{alert.title}</h4>
                              <p>{alert.detail}</p>
                              <small>Suggested next step: {alert.action}</small>
                            </article>
                          ))}
                        </div>
                      </details>
                    ))}
                  </div>
                </details>}
            <p className="analytics-help">Pending-item alerts cover reports created within the selected date range. The seven-day threshold is an operational prompt, not a service-level agreement. Review and monitoring prompts require human judgement and do not prove a cause. No external sales or inventory data is used.</p>
          </section>
          <section className="analytics-subpanel analytics-branch-opportunities">
            <h3><TrendingUp size={16} /> Recurring operational patterns</h3>
            <p className="analytics-help">Patterns are based on no-purchase reasons recorded on separate calendar days. A pattern appearing on two or more days is labelled recurring in recorded activity. This is a descriptive signal, not proof of a persistent cause. Partial-purchase stock gaps are shown separately.</p>
            {operationalPatternStats.length === 0
              ? <p className="corrections-empty">No branch visits are available for pattern analysis in this period.</p>
              : <div className="analytics-branch-opportunity-grid">{operationalPatternStats.map((branch) => (
                <article className="analytics-branch-opportunity-card" key={branch.id}>
                  <div className="analytics-row-label"><strong>{branch.name}</strong><span>{branch.total} visits · {branch.activeDays} recorded days</span></div>
                  {branch.categories.length === 0
                    ? <p className="analytics-help">No no-purchase reasons were recorded for this branch in the selected period.</p>
                    : branch.categories.map((pattern) => (
                      <div className="analytics-pattern-row" key={pattern.id}>
                        <div className="analytics-row-label"><strong>{pattern.label}</strong><span>{pattern.visits} visits · {pattern.days} days</span></div>
                        <small>{pattern.status}</small>
                      </div>
                    ))}
                  <div className="analytics-pattern-row">
                    <div className="analytics-row-label"><strong>Purchases with stock gaps</strong><span>{branch.partialPurchaseStockGaps} visits · {branch.partialPurchaseStockGapDays} days</span></div>
                    <small>{branch.partialPurchaseStatus}. These visits included a purchase and an unavailable-item flag.</small>
                  </div>
                  <p>{branch.categories.some((item) => item.id === "stock" && item.days >= 2)
                    ? `Management action: review the unavailable-item reports at ${branch.name} and check whether the same stock barriers are appearing across different days.`
                    : branch.categories.some((item) => item.id === "price" && item.days >= 2)
                      ? `Management action: review the price concerns recorded at ${branch.name} across the reported days and check whether suitable alternatives can be offered.`
                      : branch.categories.some((item) => item.id === "unrecorded")
                        ? `Management action: improve reason capture at ${branch.name} so recurring causes can be assessed more reliably.`
                        : `Management action: continue recording visits at ${branch.name}. The current data does not establish a repeated issue across multiple days.`}</p>
                </article>
              ))}</div>}
            <p className="analytics-help">The selected date and branch filters apply. A day without saved visits is treated as missing recording activity, not proof that a branch was closed. Product names are not used to recommend restocking.</p>
          </section>
          <section hidden={!isVisible("sales-opportunities")} className="analytics-subpanel analytics-sales-opportunities">
            <h3><TrendingUp size={16} /> Sales opportunity signals</h3>
            <p className="analytics-help">These are signals from recorded visits, not revenue or confirmed lost-sales values. Counts update with the selected dates and branch.</p>
            <div className="analytics-sales-opportunity-grid">
              {salesOpportunitySignals.map((signal) => <article className="analytics-sales-opportunity-card" key={signal.id}>
                <span>{signal.label}</span>
                <strong>{signal.count.toLocaleString()}</strong>
                <small>{signal.denominator ? String(percent(signal.count, signal.denominator)) + "% of " + signal.denominator.toLocaleString() + (signal.id === "partial" ? " purchases" : " no-purchase visits") : "No denominator records in this period"}</small>
                <p>{signal.description}</p>
                <small className="analytics-sales-action">{signal.action}</small>
              </article>)}
            </div>
            <ul className="analytics-insight-list">{salesOpportunityInsights.map((insight, index) => <li key={index}>{insight}</li>)}</ul>
          </section>
          {isVisible("kpi-unavailable") && <div className="history-summary analytics-kpis analytics-optional-kpi">
            <div><strong>{unavailableRequests.toLocaleString()}</strong><span>Unavailable-item requests</span></div>
          </div>}
          <div className="analytics-grid">
            <section hidden={!isVisible("outcomes")} className="analytics-subpanel analytics-chart-card">
              <h3><BarChart3 size={16} /> Outcome distribution</h3>
              <p className="analytics-help">How recorded visits ended during this period.</p>
              <AnalyticsPieChart data={outcomeStats.map((item) => ({ label: item.label, count: item.count, color: item.color }))} variant="donut" centerValue={analysisVisits.length.toLocaleString()} centerLabel="Total visits" />
              <p className="analytics-help">Purchase conversion is purchases divided by all visits. Every visit has one of two outcomes: purchase or no purchase.</p>
            </section>
            <section hidden={!isVisible("weekday")} className="analytics-subpanel analytics-chart-card">
              <h3><CalendarDays size={16} /> Visits by weekday</h3>
              <p className="analytics-help">Average visits per occurrence of each weekday. The count below each bar shows how many days contributed to the average.</p>
              <div className="analytics-weekday-chart">
                {weekdayStats.map((day) => <div className="analytics-weekday" key={day.label} title={`${day.label}: average ${day.average.toFixed(1)} visits across ${day.occurrences} days (${day.total} total)`}>
                  <strong>{day.average ? day.average.toFixed(1) : ""}</strong><span className="analytics-weekday-track"><i style={{ height: `${Math.max(day.average ? 5 : 2, day.average / Math.max(1, ...weekdayStats.map((item) => item.average)) * 100)}%` }} /></span><small>{day.label}<br />{day.occurrences}d</small>
                </div>)}
              </div>
              <p className="analytics-help">Patterns are descriptive. Different date coverage can affect comparisons.</p>
            </section>
            <section hidden={!isVisible("branch-snapshot")} className="analytics-subpanel">
              <h3><GitCompare size={16} /> Branch snapshot</h3>
              <p className="analytics-help">A quick view of recorded activity for the selected branch scope.</p>
              {branchStats.map((item) => (
                <div className="analytics-branch-row" key={item.id}>
                  <div className="analytics-row-label"><strong>{item.name}</strong><span>{item.total} visits</span></div>
                  <div className="progress-track"><span className="progress-fill purchase-fill" style={{ width: `${item.total / maxBranch * 100}%` }} /></div>
                  <div className="analytics-stacked-bar" aria-label={`${item.name}: ${item.purchases} purchased, ${item.noPurchase} no purchase`}>
                    {[
                      { count: item.purchases, color: "#23875b" },
                      { count: item.noPurchase, color: "#e27b48" },
                    ].filter((part) => part.count > 0).map((part, index) => <span key={index} style={{ width: `${part.count / Math.max(1, item.total) * 100}%`, background: part.color }} />)}
                  </div>
                  <div className="analytics-row-meta"><span>{item.purchases} purchases</span><span>{item.noPurchase} no purchase</span></div>
                </div>
              ))}
              {branchStats.length === 0 && <p className="corrections-empty">No branches are available for analysis.</p>}
            </section>
            <section hidden={!isVisible("insights")} className="analytics-subpanel analytics-insight-panel">
              <h3><TrendingUp size={16} /> Quick insights</h3>
              {analysisVisits.length === 0 ? <p className="corrections-empty">No visits were recorded in this reporting period.</p> : (
                <ul className="analytics-insight-list">
                  <li><strong>{conversion}%</strong> purchase conversion across all visits.</li>
                  <li><strong>{noPurchaseRate}%</strong> of visits ended without a purchase.</li>
                  <li><strong>{noPurchaseShare}%</strong> of all recorded visits ended without a purchase.</li>
                  <li>{topBranch ? selectedBranchId === "all" ? <><strong>{topBranch.name}</strong> has the highest conversion among branches with at least {MIN_BRANCH_SAMPLE} visits.</> : <>The selected branch, <strong>{topBranch.name}</strong>, has a conversion rate of <strong>{topBranch.conversion}%</strong> from {topBranch.resolved} visits.</> : `No branch has at least ${MIN_BRANCH_SAMPLE} visits, so conversion rankings are withheld.`}</li>

                </ul>
              )}
              <p className="analytics-help">These are descriptive summaries, not proof of why performance changed.</p>
            </section>
          </div>
        </div>
      )}

      {activeTab === "branches" && (
        <div className="analytics-tab-content">
          <section className="analytics-subpanel analytics-dynamic-insights"><h3>What the data suggests</h3><p className="analytics-help">These observations update with the selected dates, branch and saved visit records.</p><ul className="analytics-insight-list">{branchDynamicInsights.map((insight, index) => <li key={index}>{insight}</li>)}</ul></section>
          <div hidden={!isVisible("branch-kpis")} className="history-summary analytics-kpis analytics-branch-summary">
            <div><strong>{branchStats.length}</strong><span>Branches included</span></div>
            <div><strong>{branchStats.filter((item) => item.total > 0).length}</strong><span>Branches with visits</span></div>
            <div><strong>{busiestBranch ? busiestBranch.name + " · " + busiestBranch.total : "No data"}</strong><span>Highest footfall branch (visits)</span></div>
            <div><strong>{topBranch ? topBranch.name + " · " + topBranch.conversion + "% (n=" + topBranch.resolved + ")" : "Insufficient sample"}</strong><span>Highest conversion ({MIN_BRANCH_SAMPLE}+ visits)</span></div>
            <div><strong>{lowestConversionBranch ? lowestConversionBranch.name + " · " + lowestConversionBranch.conversion + "% (n=" + lowestConversionBranch.resolved + ")" : "Insufficient sample"}</strong><span>Lowest conversion ({MIN_BRANCH_SAMPLE}+ visits)</span></div>
            <div><strong>{mostNoPurchaseBranch ? mostNoPurchaseBranch.name + " · " + mostNoPurchaseBranch.noPurchase : "No data"}</strong><span>Most no-purchase visits</span></div>
            <div><strong>{mostUnavailableBranch ? mostUnavailableBranch.name + " · " + mostUnavailableBranch.unavailable : "No data"}</strong><span>Most unavailable-item requests</span></div>
          </div>
          <section hidden={!isVisible("branch-opportunities")} className="analytics-subpanel analytics-branch-opportunities">
            <h3><TrendingUp size={16} /> Branch opportunity signals</h3>
            <p className="analytics-help">Each branch is assessed using its recorded no-purchase reasons and visits flagged for unavailable items. Percentages use that branch's no-purchase visits as the denominator. These are operational signals, not confirmed lost revenue or proof of future demand.</p>
            {branchOpportunityStats.every((item) => item.total === 0)
              ? <p className="corrections-empty">No branch visits are available for this reporting period.</p>
              : <div className="analytics-branch-opportunity-grid">{branchOpportunityStats.filter((item) => item.total > 0).map((item) => (
                <article className="analytics-branch-opportunity-card" key={item.id}>
                  <div className="analytics-row-label"><strong>{item.name}</strong><span>{item.noPurchase} / {item.total} no purchase</span></div>
                  <div className="analytics-branch-opportunity-metrics">
                    <div><strong>{item.stockNoPurchase}</strong><span>Stock-related no-purchases</span><small>{item.stockNoPurchaseRate}% of no-purchase visits</small></div>
                    <div><strong>{item.priceNoPurchase}</strong><span>Price-related no-purchases</span><small>{item.priceNoPurchaseRate}% of no-purchase visits</small></div>
                    <div><strong>{item.partialPurchaseStockGaps}</strong><span>Purchases with stock gaps</span><small>Possible incomplete baskets</small></div>
                    <div><strong>{item.reasonCoverage}%</strong><span>Reason capture coverage</span><small>{item.unrecordedReasons} reasons not recorded</small></div>
                  </div>
                  <p>{item.action}</p>
                  {item.total < MIN_BRANCH_SAMPLE && <small className="analytics-help">Limited sample: {item.total} visits. Treat as an early signal.</small>}
                </article>
              ))}</div>}
          </section>
          <section hidden={!isVisible("branch-recording")} className="analytics-subpanel analytics-recording-panel">
            <h3><CalendarDays size={16} /> Branch recording activity</h3>
            <p className="analytics-help">Shows completed calendar days with at least one saved visit. A day without records may mean the branch was closed or that visits weren't entered, so this is a recording-coverage signal rather than proof of opening hours or staff attendance.</p>
            <div className="analytics-recording-grid">
              {branchRecordingStats.map((item) => <article key={item.id} className="analytics-recording-card">
                <div className="analytics-row-label"><strong>{item.name}</strong><span>{item.recordedDays} / {item.completedDays} days</span></div>
                <div className="progress-track"><span style={{ width: item.completedDays ? `${item.recordedDays / item.completedDays * 100}%` : "0%" }} /></div>
                <small>{item.completedDays ? percent(item.recordedDays, item.completedDays) + "% of completed calendar days had records" : "No completed days in range"}</small>
              </article>)}
            </div>
          </section>
          <div className="analytics-grid">
            <section hidden={!isVisible("branch-period-chart")} className="analytics-subpanel analytics-wide-subpanel">
              <h3><GitCompare size={16} /> Branch performance: current vs previous period</h3>
              <p className="analytics-help">{previousPeriodComplete ? "Compare each branch with the same-length period immediately before the selected dates. Visit bars use counts; conversion bars use percentages." : previousPeriodDays > 0 ? `Only ${previousPeriodDays} operational days are available in the previous window. Previous-period bars are shown for context only and should not be treated as a like-for-like comparison.` : "No completed days are available for a previous-period branch comparison."}</p>
              {comparisonBranchStats.map((item) => {
                const previous = previousBranchStats.find((row) => row.id === item.id);
                const maxVisits = Math.max(1, ...comparisonBranchStats.map((row) => row.total), ...previousBranchStats.map((row) => row.total));
                const conversionDelta = previousPeriodComplete && previous && previous.resolved > 0 && item.resolved > 0
                  ? item.conversion - previous.conversion
                  : null;
                return <article className="analytics-period-branch" key={item.id}>
                  <div className="analytics-row-label"><strong>{item.name}</strong><span>{item.total} visits now · {previous?.total ?? 0} previously</span></div>
                  <span className="analytics-period-metric-label">Visits</span>
                  <div className="analytics-paired-bars" aria-label={`${item.name} visits: current ${item.total}, previous ${previous?.total ?? 0}`}>
                    <span className="analytics-period-current" style={{ width: `${item.total / maxVisits * 100}%` }} />
                    <span className="analytics-period-previous" style={{ width: `${(previous?.total ?? 0) / maxVisits * 100}%` }} />
                  </div>
                  <span className="analytics-period-metric-label">visits: {item.resolved} now · {previous?.resolved ?? 0} previously</span>
                  <span className="analytics-period-metric-label">
                    Conversion: {item.resolved > 0 ? item.conversion + "% now (n=" + item.resolved + ")" : "No visits now"} · {previous?.resolved ? previous.conversion + "% previously (n=" + previous.resolved + ")" : "No previous baseline"}{item.resolved > 0 && item.resolved < MIN_BRANCH_SAMPLE ? " · Low sample" : ""}
                    {conversionDelta !== null && <> · {conversionDelta > 0 ? "+" : ""}{conversionDelta} percentage points</>}
                  </span>
                  <div className="analytics-paired-bars" aria-label={item.name + " conversion: " + (item.resolved > 0 ? item.conversion + " percent current" : "no current baseline") + ", " + (previous?.resolved ? previous.conversion + " percent previous" : "no previous baseline")}>
                    {item.resolved > 0 && <span className="analytics-period-current" style={{ width: `${item.conversion}%` }} />}
                    {previous?.resolved ? <span className="analytics-period-previous" style={{ width: `${previous.conversion}%` }} /> : null}
                  </div>
                </article>;
              })}
              <div className="analytics-period-legend"><span><i className="analytics-period-current" /> Current period</span><span><i className="analytics-period-previous" /> Previous period</span></div>
            </section>
            <section hidden={!isVisible("branch-performance")} className="analytics-subpanel analytics-wide-subpanel">
              <h3><GitCompare size={16} /> {selectedBranchId === "all" ? "Branch performance comparison" : "Selected branch performance"}</h3>
              <p className="analytics-help">Review visit volume, outcomes and conversion for the selected branch scope. Each conversion rate shows its visit sample size. Rates below {MIN_BRANCH_SAMPLE} visits are marked low sample.</p>
              {branchStats.map((item) => (
                <div className="analytics-branch-row" key={item.id}>
                  <div className="analytics-row-label"><strong>{item.name}</strong><span>{item.total.toLocaleString()} visits · {item.resolved > 0 ? item.conversion + "% conversion" : "No visits"}{item.resolved > 0 && item.resolved < MIN_BRANCH_SAMPLE ? " · Low sample" : ""}</span></div>
                  <div className="progress-track"><span className="progress-fill purchase-fill" style={{ width: `${item.total / maxBranch * 100}%` }} /></div>
                  <div className="analytics-row-meta"><span>{item.purchases} purchases</span><span>{item.noPurchase} no purchase</span></div>
                  <div className="analytics-row-meta"><span>{item.unavailable} unavailable-item requests</span></div>
                  <button type="button" className="text-button analytics-expand-button" aria-expanded={Boolean(expandedBranchDetails[item.id])} onClick={() => setExpandedBranchDetails((current) => ({ ...current, [item.id]: !current[item.id] }))}>
                    {expandedBranchDetails[item.id] ? "Hide detailed breakdown" : "Show detailed breakdown"}
                  </button>
                  {expandedBranchDetails[item.id] && <div className="analytics-branch-detail">
                    <div className="analytics-row-meta"><span>Share of all visits</span><strong>{percent(item.total, analysisVisits.length)}%</strong><span>Share of all purchases</span><strong>{percent(item.purchases, purchases)}%</strong></div>
                    <div className="analytics-row-meta"><span>No-purchase rate</span><strong>{percent(item.noPurchase, item.resolved)}%</strong><span>Unavailable request rate</span><strong>{percent(item.unavailable, item.total)}%</strong></div>
                    <strong>Reasons for no purchase</strong>
                    {(reasonBranchStats.find((entry) => entry.id === item.id)?.reasons ?? []).length === 0
                      ? <p className="corrections-empty">No no-purchase reasons recorded for this branch in this period.</p>
                      : (reasonBranchStats.find((entry) => entry.id === item.id)?.reasons ?? []).map((reason) => <div className="analytics-reason-branch-row" key={reason.reason}>
                        <div className="analytics-row-label"><span>{reason.reason}</span><strong>{reason.count} · {percent(reason.count, item.noPurchase)}%</strong></div>
                        <div className="progress-track"><span style={{ width: percent(reason.count, item.noPurchase) + "%" }} /></div>
                      </div>)}
                  </div>}
                </div>
              ))}
              {branchStats.length === 0 && <p className="corrections-empty">No branches are available for analysis.</p>}
            </section>
          </div>
        </div>
      )}

      {activeTab === "trends" && (
        <div className="analytics-tab-content">
          <section className="analytics-subpanel analytics-dynamic-insights"><h3>What the data suggests</h3><p className="analytics-help">These observations update with the selected dates, branch and saved visit records.</p><ul className="analytics-insight-list">{trendDynamicInsights.map((insight, index) => <li key={index}>{insight}</li>)}</ul></section>
          <section hidden={!isVisible("period-daily-chart")} className="analytics-subpanel analytics-wide-subpanel">
            <h3><TrendingUp size={16} /> Daily visits: current vs previous period</h3>
            <p className="analytics-help">Each pair compares the same position in two equal-length periods. Scroll horizontally on mobile for longer ranges.</p>
            {!previousPeriodComplete
              ? <p className="analytics-help analytics-comparison-empty">{rangeDays === 0 ? "No completed days are available for a daily comparison." : "A daily comparison is unavailable because the full previous period falls partly before the 14 October 2026 operational start date."}</p>
              : <div className="analytics-period-daily-chart" role="img" aria-label="Daily visits comparison, current period versus previous period">
                {periodDailyComparison.map((day) => <div className="analytics-period-day" key={day.index} title={`Day ${day.index}: current ${day.current} visits; previous ${day.previous} visits`}>
                  <div className="analytics-period-day-bars"><span className="analytics-period-current" style={{ height: `${day.current / maxPeriodDaily * 100}%` }} /><span className="analytics-period-previous" style={{ height: `${day.previous / maxPeriodDaily * 100}%` }} /></div>
                  <small>{day.index % 5 === 1 || day.index === 1 || day.index === rangeDays ? day.index : ""}</small>
                </div>)}
              </div>}
            <div className="analytics-period-legend"><span><i className="analytics-period-current" /> Current period</span><span><i className="analytics-period-previous" /> Previous period</span></div>
          </section>
          <section hidden={!isVisible("weekday-outcomes")} className="analytics-subpanel analytics-wide-subpanel">
            <h3><BarChart3 size={16} /> Visit outcomes by weekday</h3>
            <p className="analytics-help">Each visit is counted as either a purchase or no purchase.</p>
            <div className="analytics-weekday-outcomes">
              {weekdayStats.map((day) => { return <div className="analytics-weekday-outcome" key={day.label}>
                <div className="analytics-row-label"><strong>{day.label}</strong><span>{day.total} visits across {day.occurrences} days · {percent(day.purchases, day.total)}% conversion</span></div>
                <div className="analytics-stacked-bar" aria-label={`${day.label}: ${day.purchases} purchases, ${day.noPurchase} no purchase`}>
                  <span className="analytics-stack-purchased" style={{ width: `${day.purchases / Math.max(1, day.total) * 100}%` }} />
                  <span className="analytics-stack-no-purchase" style={{ width: `${day.noPurchase / Math.max(1, day.total) * 100}%` }} />
                </div>
              </div>; })}
            </div>
            <div className="analytics-period-legend"><span><i className="analytics-stack-purchased" /> Purchased</span><span><i className="analytics-stack-no-purchase" /> No purchase</span></div>
          </section>
          <div className="analytics-trends-stack">
          <section hidden={!isVisible("daily-trend")} className="analytics-subpanel analytics-trend">
            <h3><CalendarDays size={16} /> Daily visit trend</h3>
            <p className="analytics-help">Each bar shows all recorded visits for that Lagos calendar date. When Include today is on, the final bar is labelled Today* to show it is still in progress. Scroll horizontally on smaller screens to see the full period.</p>
            <div className="analytics-daily-chart analytics-daily-chart-stacked" role="img" aria-label="Daily visit counts by outcome for the selected reporting period">
              {dailyStats.map((day) => (
                <div className="analytics-day" key={day.date} title={`${day.date}: ${day.total} visits, ${day.purchases} purchases, ${day.noPurchase} no purchase${day.date === today ? " · in progress" : ""}`}>
                  <span className="analytics-day-count">{day.total || ""}</span>
                  <span className="analytics-day-stack" style={{ height: `${Math.max(day.total ? 8 : 2, day.total / peak * 100)}%` }}>
                    {day.purchases > 0 && <i className="analytics-stack-purchased" style={{ height: `${day.purchases / Math.max(1, day.total) * 100}%` }} />}
                    {day.noPurchase > 0 && <i className="analytics-stack-no-purchase" style={{ height: `${day.noPurchase / Math.max(1, day.total) * 100}%` }} />}
                  </span>
                  <span className="analytics-day-label">{day.date === today ? "Today*" : day.date.slice(5)}</span>
                </div>
              ))}
            </div>
            <div className="analytics-legend analytics-trend-legend">
              {outcomeStats.map((item) => <div key={item.label}><span className="analytics-legend-dot" style={{ background: item.color }} /><span>{item.label}</span></div>)}
            </div>
          </section>
            <div className="analytics-grid analytics-secondary-trends">
              <section hidden={!isVisible("weekday-conversion")} className="analytics-subpanel analytics-chart-card">
                <h3><TrendingUp size={16} /> Purchase conversion by weekday</h3>
                <p className="analytics-help">Purchases divided by all visits for each weekday. Weekday averages use completed days only.</p>
                <div className="analytics-weekday-chart">
                  {weekdayStats.map((day) => {
                    const rate = percent(day.purchases, day.total);
                    return <div className="analytics-weekday" key={day.label} title={`${day.label}: ${rate}% conversion from ${day.total} visits across ${day.occurrences} days`}>
                      <strong>{day.total ? `${rate}%` : "—"}</strong><span className="analytics-weekday-track conversion-track"><i style={{ height: `${Math.max(rate ? 5 : 2, rate)}%` }} /></span><small>{day.label}<br />{day.occurrences}d</small>
                    </div>;
                  })}
                </div>
              </section>
            </div>
            <section hidden={!isVisible("hourly")} className="analytics-subpanel analytics-pattern-panel">
              <h3><Clock3 size={16} /> Individual record-entry times</h3>
              <p className="analytics-help">This chart shows individual record-entry times in Lagos time, not confirmed customer arrival times. Batch-entered visits are excluded because they share an insert timestamp. Entries before opening are also excluded. Closing times are not configured yet, so delayed entries may still affect the pattern.</p>
              <p className="analytics-help">Excluded from this chart: {hourlyAnalysis.batchExcluded} batch-entered records, {hourlyAnalysis.beforeOpeningExcluded} records before opening and {hourlyAnalysis.invalidTimestampExcluded} records with invalid timestamps.</p>
              <label className="analytics-hour-threshold">Show hours with at least
                <input type="text" inputMode="numeric" pattern="[0-9]*" value={minimumHourlyVisits} onChange={(event) => setMinimumHourlyVisits(event.target.value.replace(/[^0-9]/g, ""))} aria-label="Minimum visits per hour" />
                visits
              </label>
              <div className="analytics-hour-chart-scroll"><div className="analytics-hour-chart" role="group" aria-label="Individual record-entry counts by hour in Lagos time" style={{ gridTemplateColumns: `repeat(${Math.max(1, visibleBusyHourStats.length)}, minmax(36px, 1fr))`, minWidth: `${Math.max(1, visibleBusyHourStats.length) * 36}px` }}>
                {visibleBusyHourStats.map((hour) => <div className="analytics-hour" key={hour.hour} title={hour.label + ": " + hour.total + " visits"}>
                  <strong>{hour.total.toLocaleString()}</strong><span className="analytics-hour-track"><i style={{ height: (hour.total ? Math.max(5, hour.total / maxHour * 100) : 2) + "%" }} /></span><small>{hour.label.replace(" am","a").replace(" pm","p")}</small><small className="analytics-hour-conversion">{hour.total ? percent(hour.purchases, hour.total) + "% buy" : "—"}</small>
                </div>)}
                {visibleBusyHourStats.length === 0 && <p className="corrections-empty">No hours reached this minimum in the selected period.</p>}
              </div></div>
              <div className="analytics-pattern-highlights">
                <div><span>Peak recorded hour</span><strong>{peakHour?.label ?? "No data"}</strong><small>{peakHour ? peakHour.total + " visits" : "No timestamped visits"}</small></div>
                <div><span>Quietest active hour</span><strong>{quietHour?.label ?? "No data"}</strong><small>{quietHour ? quietHour.total + " visits" : "No timestamped visits"}</small></div>
              </div>
            </section>
            <section hidden={!isVisible("daily-averages")} className="analytics-subpanel analytics-daily-summary">
              <h3><TrendingUp size={16} /> Daily averages &amp; peak days</h3>
              <p className="analytics-help">The average and peak-day figures use completed days with at least one recorded visit. Today is excluded because its figures may still be incomplete.</p>
              <div className="analytics-pattern-highlights">
                <div><span>Average on recorded days</span><strong>{averageDailyFootfall.toFixed(1)}</strong><small>visits per active recorded day</small></div>
                <div><span>Busiest recorded day</span><strong>{busiestDay?.date ?? "No data"}</strong><small>{busiestDay ? busiestDay.total + " visits" : "No visits in range"}</small></div>
                <div><span>Quietest recorded day</span><strong>{quietestRecordedDay?.date ?? "No data"}</strong><small>{quietestRecordedDay ? quietestRecordedDay.total + " visits" : "No visits in range"}</small></div>
              </div>
              <div className="analytics-daily-average-chart">
                {completedDailyStats.map(day => <div key={day.date} title={day.date + ": " + day.total + " visits"}><span style={{height: Math.max(day.total ? 4 : 1, day.total / Math.max(1,...completedDailyStats.map(item=>item.total))*100) + "%" }} /><small>{day.date.slice(8)}</small></div>)}
              </div>
            </section>
          </div>
        </div>
      )}

      {activeTab === "reasons" && (
        <div className="analytics-tab-content">
          <section className="analytics-subpanel analytics-dynamic-insights"><h3>What the data suggests</h3><p className="analytics-help">These observations update with the selected dates, branch and saved visit records.</p><ul className="analytics-insight-list">{reasonDynamicInsights.map((insight, index) => <li key={index}>{insight}</li>)}</ul></section>
          <div hidden={!isVisible("reason-kpis")} className="history-summary analytics-kpis analytics-reason-kpis">
            <div><strong>{noPurchase > 0 ? reasonStats.length : "—"}</strong><span>Recorded reason categories</span></div>
            <div><strong>{reasonStats[0]?.reason ?? (noPurchase > 0 ? "Not recorded" : "No data")}</strong><span>Most frequent reason</span><small>{reasonStats[0] ? reasonStats[0].count + " visits" : noPurchase > 0 ? "No reason values saved" : "No no-purchase visits"}</small></div>
            <div><strong>{stockRelatedNoPurchaseRate}%</strong><span>Stock-related no-purchase rate</span><small>{stockRelatedNoPurchase} visits / {analysisVisits.length} total visits</small></div>
            <div><strong>{priceRelatedNoPurchaseRate}%</strong><span>Price-related no-purchase rate</span><small>{priceRelatedNoPurchase} visits / {analysisVisits.length} total visits</small></div>
          </div>
          <section hidden={!isVisible("reason-breakdown")} className="analytics-subpanel analytics-reasons-panel">
            <h3><BarChart3 size={16} /> Operational action groups</h3>
            <p className="analytics-help">Groups are based on the saved no-purchase reason. Rates below use all visits in the selected scope as the denominator.</p>
            <AnalyticsPieChart
              data={reasonGroupStats.map((group, index) => ({ label: group.label, count: group.count, color: ["#23875b", "#e27b48", "#7b83d8", "#87938a"][index] }))}
              variant="donut"
              centerValue={noPurchase.toLocaleString()}
              centerLabel="No-purchase"
            />
            <div className="analytics-action-group-grid">
              {reasonGroupStats.map((group) => <article className="analytics-action-group" key={group.id}>
                <div className="analytics-row-label"><strong>{group.label}</strong><span>{group.count} · {group.shareOfNoPurchase}% of no-purchase visits</span></div>
                <p>{group.action}</p>
                {group.reasons.map((item) => <div className="analytics-action-reason" key={item.reason}><span>{item.reason}</span><strong>{item.count}</strong></div>)}
              </article>)}
            </div>
          </section>
          <section hidden={!isVisible("reason-breakdown")} className="analytics-subpanel analytics-reasons-panel">
            <h3><Search size={16} /> No-purchase reasons</h3>
            <p className="analytics-help">Counts and percentages are based on no-purchase visits in the selected period. Explicitly selected Other / Unknown is kept separate from visits where no reason was saved.</p>
            {noPurchase === 0 && <p className="corrections-empty">No no-purchase visits were recorded in this period, so there are no reason metrics to summarise.</p>}
            {reasonStats.length === 0 && noPurchase > 0 && <p className="corrections-empty">No reasons were saved for the no-purchase visits in this period.</p>}
            {reasonStats.length > 0 && reasonStats.map((item, index) => {
              const colors = ["#e27b48", "#7b83d8", "#2395a8", "#c85e91", "#7b9b45", "#ba8a38"];
              return <div className="analytics-reason-row" key={item.reason}>
                <div className="analytics-row-label"><strong>{item.reason}</strong><span>{item.count.toLocaleString()} · {percent(item.count, noPurchase)}%</span></div>
                <div className="progress-track"><span className="analytics-reason-fill" style={{ width: `${item.count / Math.max(1, noPurchase) * 100}%`, background: colors[index % colors.length] }} /></div>
              </div>;
            })}
          </section>
          <section hidden={!isVisible("reason-branches")} className="analytics-subpanel analytics-reason-branch-panel">
            <h3><GitCompare size={16} /> Reasons by branch</h3>
            <p className="analytics-help">See which reasons are being recorded at each branch. Counts reflect no-purchase visits within the selected date range.</p>
            <div className="analytics-reason-branch-grid">
              {reasonBranchStats.map((branch) => <article className="analytics-reason-branch-card" key={branch.id}>
                <div className="analytics-row-label"><strong>{branch.name}</strong><span>{branch.total} no-purchase visits · {percent(branch.total, noPurchase)}% of all no-purchase visits</span></div>
                <div className="analytics-row-meta"><span>{branch.reasons.length} reason categories</span><span>Top reason: {branch.reasons[0]?.reason ?? "None recorded"}</span></div>
                {branch.reasons.length === 0 ? <p className="corrections-empty">No reasons recorded.</p> : (expandedReasonBranches[branch.id] ? branch.reasons : branch.reasons.slice(0, 5)).map((item, index) => {
                  const colors = ["#e27b48", "#7b83d8", "#2395a8", "#c85e91", "#7b9b45", "#ba8a38"];
                  return <div className="analytics-reason-branch-row" key={item.reason}>
                    <div className="analytics-row-label"><span>{item.reason}</span><strong>{item.count} · {percent(item.count, branch.total)}%</strong></div>
                    <div className="progress-track"><span style={{ width: `${item.count / Math.max(1, branch.total) * 100}%`, background: colors[index % colors.length] }} /></div>
                  </div>;
                })}
                {branch.reasons.length > 5 && <button type="button" className="text-button analytics-expand-button" aria-expanded={Boolean(expandedReasonBranches[branch.id])} onClick={() => setExpandedReasonBranches((current) => ({ ...current, [branch.id]: !current[branch.id] }))}>{expandedReasonBranches[branch.id] ? "Show top 5 reasons" : `Show all ${branch.reasons.length} reasons`}</button>}
              </article>)}
            </div>
          </section>
        </div>
      )}
      <div className="analytics-export-bottom">
        <div className="analytics-export-actions">
          <button type="button" className="analytics-export-button analytics-export-current" onClick={() => downloadAnalysisPdf(false)} disabled={loading || Boolean(error)}>
            <FileDown size={17} /><span><strong>Export current section</strong><small>Download the section you're viewing</small></span>
          </button>
          <button type="button" className="analytics-export-button analytics-export-complete" onClick={() => downloadAnalysisPdf(true)} disabled={loading || Boolean(error)}>
            <Files size={17} /><span><strong>Export complete report</strong><small>All 4 sections, separated in the PDF</small></span>
          </button>
        </div>
      </div>
      <p className="history-footnote">Analytics use saved visit records only. This view does not edit, move, or delete data.</p>
      <p className="analytics-hours-note"><Clock3 size={12} /> Opening hours: Mon–Sat 8:00 AM · Sunday 2:00 PM. Hourly charts exclude pre-opening records; daily totals remain unchanged.</p>
    </section>
  );
}
