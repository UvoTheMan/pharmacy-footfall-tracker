import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { CalendarDays, Check, Download, Edit3, Search, X } from "lucide-react";
import { jsPDF } from "jspdf";
import { supabase } from "../lib/supabase";

type Branch = { id: string; name: string };
type Profile = { user_id: string; role: "staff" | "admin"; active: boolean };
type UnavailableItem = {
  id: string;
  visit_id: string;
  branch_id: string;
  item_name: string;
  brand_name: string | null;
  reported_on: string;
  recorded_at: string;
  resolved_at: string | null;
  created_by: string;
  status: "pending" | "reviewed" | "resolved";
  image_path: string | null;
  photo_url?: string;
  branches?: { name: string } | null;
};

type StockVisit = {
  id: string;
  branch_id: string;
  visit_date: string;
  outcome: "purchased" | "not_purchased";
  reason: string | null;
  unavailable_item_requested: boolean;
};

type Props = { branches: Branch[]; profile: Profile; userId: string; activeBranchId: string | null };

const dateKey = (date: Date) => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
};
const todayKey = () => dateKey(new Date());
const STOCK_INTELLIGENCE_START = "2026-10-14";

function dateMinusDays(days: number) {
  const today = todayKey().split("-").map(Number);
  const date = new Date(Date.UTC(today[0], today[1] - 1, today[2] - days, 12));
  return dateKey(date);
}

function formatResolutionHours(hours: number | null) {
  if (hours === null) return "Not available";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  if (hours < 48) return `${hours.toFixed(1)} hours`;
  return `${(hours / 24).toFixed(1)} days`;
}

function displayDate(value: string) {
  return new Intl.DateTimeFormat("en-NG", {
    timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric",
  }).format(new Date(value + "T12:00:00"));
}

export default function UnavailableItems({ branches, profile, userId, activeBranchId }: Props) {
  const [items, setItems] = useState<UnavailableItem[]>([]);
  const [stockVisits, setStockVisits] = useState<StockVisit[]>([]);
  const [itemVisitContexts, setItemVisitContexts] = useState<StockVisit[]>([]);
  const [registerBranches, setRegisterBranches] = useState<Branch[]>(branches);
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [branchFilter, setBranchFilter] = useState(profile.role === "admin" ? "all" : activeBranchId ?? "");
  const [statusFilter, setStatusFilter] = useState<"all" | UnavailableItem["status"]>("all");
  const [visibleItemCount, setVisibleItemCount] = useState(10);
  const [fromDate, setFromDate] = useState(dateMinusDays(89));
  const [toDate, setToDate] = useState(todayKey());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<UnavailableItem | null>(null);
  const [editName, setEditName] = useState("");
  const [saving, setSaving] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkSaving, setBulkSaving] = useState(false);
  const [exportFromDate, setExportFromDate] = useState(dateMinusDays(29));
  const [exportToDate, setExportToDate] = useState(todayKey());

  useEffect(() => {
    let cancelled = false;
    async function loadBranchLabels() {
      if (!supabase) {
        setRegisterBranches(branches);
        return;
      }
      const result = await supabase.rpc("list_active_branch_labels");
      if (cancelled) return;
      setRegisterBranches(!result.error && result.data?.length
        ? result.data as Branch[]
        : branches);
    }
    void loadBranchLabels();
    return () => { cancelled = true; };
  }, [branches]);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    setBranchFilter(profile.role === "admin" ? "all" : activeBranchId ?? "");
    setSelectedIds(new Set());
  }, [profile.role, activeBranchId]);

  const loadItems = useCallback(async () => {
    setLoading(true);
    setError("");
    if (!supabase) {
      setError("The database connection is unavailable. Please try opening the register again.");
      setItems([]);
      setStockVisits([]);
      setItemVisitContexts([]);
      setLoading(false);
      return;
    }
    try {
      const earliest = dateMinusDays(89);
      const latest = todayKey();
      const safeFrom = fromDate < earliest ? earliest : fromDate;
      const safeTo = toDate > latest ? latest : toDate;
      if (safeFrom > safeTo) {
        setItems([]);
        setStockVisits([]);
        setItemVisitContexts([]);
        setError("Choose a valid date range within the last 90 days.");
        return;
      }
      const records: UnavailableItem[] = [];
      const pageSize = 1000;
      for (let offset = 0; ; offset += pageSize) {
        let query = supabase
          .from("unavailable_items")
          .select("id,visit_id,branch_id,item_name,brand_name,reported_on,recorded_at,resolved_at,created_by,status,image_path,branches(name)")
          .gte("reported_on", safeFrom)
          .lte("reported_on", safeTo);
        if (profile.role !== "admin") query = query.eq("branch_id", activeBranchId!);
        const result = await query
          .order("reported_on", { ascending: false })
          .order("recorded_at", { ascending: false })
          .order("id", { ascending: true })
          .range(offset, offset + pageSize - 1);
        if (result.error) {
          setItems([]);
          setStockVisits([]);
          setItemVisitContexts([]);
          setError("Could not load unavailable items: " + result.error.message);
          return;
        }
        const page = (result.data ?? []) as unknown as UnavailableItem[];
        records.push(...page);
        if (page.length < pageSize) break;
      }
      const flaggedVisits: StockVisit[] = [];
      for (let offset = 0; ; offset += pageSize) {
        let visitQuery = supabase
          .from("visits")
          .select("id,branch_id,visit_date,outcome,reason,unavailable_item_requested")
          .eq("unavailable_item_requested", true)
          .gte("visit_date", safeFrom < STOCK_INTELLIGENCE_START ? STOCK_INTELLIGENCE_START : safeFrom)
          .lte("visit_date", safeTo);
        if (profile.role !== "admin") visitQuery = visitQuery.eq("branch_id", activeBranchId!);
        const visitResult = await visitQuery
          .order("visit_date", { ascending: false })
          .order("recorded_at", { ascending: false })
          .range(offset, offset + pageSize - 1);
        if (visitResult.error) throw visitResult.error;
        const page = (visitResult.data ?? []) as StockVisit[];
        flaggedVisits.push(...page);
        if (page.length < pageSize) break;
      }

      const visitContexts: StockVisit[] = [];
      const visitIds = [...new Set(records.map((item) => item.visit_id))];
      for (let index = 0; index < visitIds.length; index += 500) {
        const visitResult = await supabase
          .from("visits")
          .select("id,branch_id,visit_date,outcome,reason,unavailable_item_requested")
          .in("id", visitIds.slice(index, index + 500));
        if (visitResult.error) throw visitResult.error;
        visitContexts.push(...((visitResult.data ?? []) as StockVisit[]));
      }

      setStockVisits(flaggedVisits);
      setItemVisitContexts(visitContexts);

      const paths = records.flatMap((item) => item.image_path ? [item.image_path] : []);
      const photoUrls = new Map<string, string>();
      for (let index = 0; index < paths.length; index += 100) {
        const signed = await supabase.storage.from("unavailable-item-photos").createSignedUrls(paths.slice(index, index + 100), 3600);
        if (signed.error) {
          setError("Reports loaded, but some photos could not be opened: " + signed.error.message);
          continue;
        }
        for (const entry of signed.data ?? []) {
          if (entry.path && entry.signedUrl) photoUrls.set(entry.path, entry.signedUrl);
        }
      }
      setItems(records.map((item) => ({ ...item, photo_url: item.image_path ? photoUrls.get(item.image_path) : undefined })));
    } catch {
      setItems([]);
      setStockVisits([]);
      setItemVisitContexts([]);
      setError("The unavailable-items register could not be restored. Please try again.");
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, profile.role, activeBranchId]);

  useEffect(() => {
    let refreshTimer: number | undefined;
    const scheduleRefresh = () => {
      // Mobile Chrome can emit both visibilitychange and focus when returning
      // to a suspended tab. Coalesce them into one data refresh.
      if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined;
        void loadItems();
      }, 200);
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") scheduleRefresh();
    };
    const recoverFromBrowserRestore = (event: PageTransitionEvent) => {
      // Refresh the register after a back-forward-cache restore without
      // reloading the entire app and forcing authentication/workspace startup.
      if (event.persisted) scheduleRefresh();
    };
    void loadItems();
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("pageshow", recoverFromBrowserRestore);
    return () => {
      if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("pageshow", recoverFromBrowserRestore);
    };
  }, [loadItems]);

  const intelligenceItems = useMemo(() => items.filter((item) =>
    profile.role !== "admin" || branchFilter === "all" || item.branch_id === branchFilter
  ), [items, profile.role, branchFilter]);

  const unavailableIntelligence = useMemo(() => {
    const branchAllowed = (branchId: string) => profile.role === "admin"
      ? branchFilter === "all" || branchId === branchFilter
      : branchId === activeBranchId;
    const visitContextById = new Map(itemVisitContexts.map((visit) => [visit.id, visit]));
    const inOperationalPeriod = (item: UnavailableItem) => item.reported_on >= STOCK_INTELLIGENCE_START;
    const isStockoutVisit = (visit: StockVisit) =>
      visit.outcome === "purchased" ||
      (visit.outcome === "not_purchased" && visit.reason === "Item unavailable");
    const validItems = intelligenceItems.filter((item) => {
      const visit = visitContextById.get(item.visit_id);
      return inOperationalPeriod(item) && visit?.unavailable_item_requested === true && isStockoutVisit(visit);
    });
    const mismatchedItems = intelligenceItems.filter((item) => {
      const visit = visitContextById.get(item.visit_id);
      return inOperationalPeriod(item) && visit !== undefined &&
        (visit.unavailable_item_requested !== true || !isStockoutVisit(visit));
    });
    const visibleFlaggedVisits = stockVisits.filter((visit) => branchAllowed(visit.branch_id));
    const visibleStockVisits = visibleFlaggedVisits.filter(isStockoutVisit);
    const flaggedVisitsWithOtherReason = visibleFlaggedVisits.filter((visit) =>
      visit.outcome === "not_purchased" && visit.reason !== "Item unavailable"
    );
    const reportedVisitIds = new Set(validItems.map((item) => item.visit_id));
    const flaggedVisitsWithoutItems = visibleStockVisits.filter((visit) => !reportedVisitIds.has(visit.id));
    const statusCounts = {
      total: validItems.length,
      pending: validItems.filter((item) => item.status === "pending").length,
      reviewed: validItems.filter((item) => item.status === "reviewed").length,
      resolved: validItems.filter((item) => item.status === "resolved").length,
    };
    const resolutionDurationsHours = validItems
      .filter((item) => item.status === "resolved" && item.resolved_at)
      .map((item) => Math.max(0, (new Date(item.resolved_at!).getTime() - new Date(item.recorded_at).getTime()) / 3600000))
      .sort((a, b) => a - b);
    const medianResolutionHours = resolutionDurationsHours.length === 0 ? null :
      resolutionDurationsHours.length % 2 === 1
        ? resolutionDurationsHours[Math.floor(resolutionDurationsHours.length / 2)]
        : (resolutionDurationsHours[resolutionDurationsHours.length / 2 - 1] + resolutionDurationsHours[resolutionDurationsHours.length / 2]) / 2;
    const pendingOlderThan7Days = validItems.filter((item) => {
      if (item.status !== "pending") return false;
      const age = Math.floor((Date.now() - new Date(item.reported_on + "T00:00:00Z").getTime()) / 86400000);
      return age > 7;
    }).length;
    const noPurchaseStockouts = visibleStockVisits.filter((visit) =>
      visit.outcome === "not_purchased" && visit.reason === "Item unavailable"
    ).length;
    const partialPurchaseVisits = visibleStockVisits.filter((visit) => visit.outcome === "purchased").length;
    const byBranch = registerBranches.map((branch) => {
      const rows = validItems.filter((item) => item.branch_id === branch.id);
      const branchStockVisits = visibleStockVisits.filter((visit) => visit.branch_id === branch.id);
      return {
        id: branch.id,
        name: branch.name,
        total: rows.length,
        pending: rows.filter((item) => item.status === "pending").length,
        stockoutVisits: branchStockVisits.length,
      };
    }).filter((branch) => branch.total > 0 || branch.stockoutVisits > 0)
      .sort((a, b) => b.stockoutVisits - a.stockoutVisits || b.total - a.total);
    const branchNameById = new Map(registerBranches.map((branch) => [branch.id, branch.name]));
    const productCounts = new Map<string, {
      name: string; brand: string | null; count: number;
      branches: Set<string>; branchNames: Set<string>; visits: Set<string>; days: Set<string>;
      partialPurchaseVisits: Set<string>;
    }>();
    let partialPurchaseReports = 0;
    let fullStockoutReports = 0;
    validItems.forEach((item) => {
      const cleanName = item.item_name.trim().replace(/\s+/g, " ");
      const cleanBrand = (item.brand_name ?? "").trim().replace(/\s+/g, " ");
      const key = `${cleanName.toLocaleLowerCase()}|${cleanBrand.toLocaleLowerCase()}`;
      if (!cleanName) return;
      const visit = visitContextById.get(item.visit_id);
      const current = productCounts.get(key) ?? {
        name: cleanName, brand: cleanBrand || null, count: 0,
        branches: new Set<string>(), branchNames: new Set<string>(),
        visits: new Set<string>(), days: new Set<string>(), partialPurchaseVisits: new Set<string>(),
      };
      current.count += 1;
      current.branches.add(item.branch_id);
      const branchName = branchNameById.get(item.branch_id);
      if (branchName) current.branchNames.add(branchName);
      current.visits.add(item.visit_id);
      current.days.add(item.reported_on);
      if (visit?.outcome === "purchased") {
        partialPurchaseReports += 1;
        current.partialPurchaseVisits.add(item.visit_id);
      } else {
        fullStockoutReports += 1;
      }
      productCounts.set(key, current);
    });
    const productRows = [...productCounts.values()].map((item) => ({
      ...item,
      branchCount: item.branches.size,
      visitCount: item.visits.size,
      dayCount: item.days.size,
      partialPurchaseVisitCount: item.partialPurchaseVisits.size,
      branchLabels: [...item.branchNames].sort((a, b) => a.localeCompare(b)),
    }));
    const topProducts = [...productRows]
      .sort((a, b) => b.visitCount - a.visitCount || b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 5);
    const recurringProducts = productRows
      .filter((item) => item.visitCount >= 2)
      .sort((a, b) => b.visitCount - a.visitCount || b.dayCount - a.dayCount || a.name.localeCompare(b.name))
      .slice(0, 5);
    const crossBranchProducts = productRows
      .filter((item) => item.branchCount >= 2)
      .sort((a, b) => b.branchCount - a.branchCount || b.visitCount - a.visitCount || a.name.localeCompare(b.name))
      .slice(0, 5);
    const repeatItemNameCount = productRows.filter((item) => item.visitCount >= 2).length;
    const repeatAcrossDaysCount = productRows.filter((item) => item.dayCount >= 2).length;
    const crossBranchItemCount = productRows.filter((item) => item.branchCount >= 2).length;
    const singleVisitItemNameCount = productRows.filter((item) => item.visitCount === 1).length;
    return {
      statusCounts, byBranch, topProducts, recurringProducts, crossBranchProducts,
      repeatItemNameCount, repeatAcrossDaysCount, crossBranchItemCount, singleVisitItemNameCount,
      partialPurchaseReports, fullStockoutReports,
      resolvedWithTimestampCount: resolutionDurationsHours.length,
      medianResolutionHours,
      stockoutVisitCount: visibleStockVisits.length,
      noPurchaseStockouts,
      partialPurchaseVisits,
      flaggedVisitsWithoutItems: flaggedVisitsWithoutItems.length,
      flaggedVisitsWithOtherReason: flaggedVisitsWithOtherReason.length,
      mismatchedItems: mismatchedItems.length,
      pendingOlderThan7Days,
    };
  }, [intelligenceItems, registerBranches, itemVisitContexts, stockVisits, profile.role, branchFilter, activeBranchId]);

  const filteredItems = useMemo(() => items.filter((item) => {
    const matchesName = !appliedSearch || item.item_name.toLowerCase().includes(appliedSearch.toLowerCase());
    const matchesBranch = profile.role === "admin" ? branchFilter === "all" || item.branch_id === branchFilter : item.branch_id === activeBranchId;
    const matchesStatus = statusFilter === "all" || item.status === statusFilter;
    return matchesName && matchesBranch && matchesStatus;
  }), [items, appliedSearch, branchFilter, profile.role, statusFilter, activeBranchId]);

  useEffect(() => {
    setVisibleItemCount(10);
    setSelectedIds(new Set());
  }, [filteredItems, fromDate, toDate]);

  const visibleItems = filteredItems.slice(0, visibleItemCount);

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !editing) return;
    const cleanName = editName.trim();
    if (!cleanName || cleanName.length > 180) {
      setError("Enter an item name between 1 and 180 characters.");
      return;
    }
    const statusWillReset = profile.role !== "admin" && editing.status !== "pending" && cleanName !== editing.item_name;
    setSaving(true);
    setError("");
    const result = await supabase.from("unavailable_items")
      .update({ item_name: cleanName })
      .eq("id", editing.id)
      .select("id")
      .maybeSingle();
    if (result.error || !result.data) {
      setError("Could not correct this report: " + (result.error?.message ?? "The report was not updated. Check your access and refresh the register."));
      setSaving(false);
      return;
    }
    setEditing(null);
    setSaving(false);
    setNotice(statusWillReset
      ? "Report corrected and returned to Pending assessment for admin review."
      : "Unavailable-item report corrected.");
    await loadItems();
  }

  function toggleSelected(id: string, checked: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(id); else next.delete(id);
      return next;
    });
  }

  function toggleAllFiltered(checked: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current);
      filteredItems.forEach((item) => checked ? next.add(item.id) : next.delete(item.id));
      return next;
    });
  }

  async function bulkUpdateStatus(status: "reviewed" | "resolved") {
    if (!supabase || profile.role !== "admin" || selectedIds.size === 0) return;
    const visibleSelected = filteredItems.filter((item) => selectedIds.has(item.id));
    if (!visibleSelected.length) {
      setSelectedIds(new Set());
      return;
    }
    const actionLabel = status === "reviewed" ? "mark as reviewed" : "mark as resolved";
    if (!window.confirm(`Apply this change to ${visibleSelected.length} selected report${visibleSelected.length === 1 ? "" : "s"}? They will be ${actionLabel}.`)) return;
    setBulkSaving(true);
    setError("");
    setNotice("");
    const result = await supabase.from("unavailable_items")
      .update({ status })
      .in("id", visibleSelected.map((item) => item.id))
      .select("id");
    if (result.error) {
      setError("Could not update selected reports: " + result.error.message);
    } else if ((result.data ?? []).length !== visibleSelected.length) {
      setError("Not all selected reports were updated. Refresh the register and check your permissions.");
      await loadItems();
    } else {
      setNotice(`${visibleSelected.length} report${visibleSelected.length === 1 ? "" : "s"} marked ${status}.`);
      setSelectedIds((current) => {
        const next = new Set(current);
        visibleSelected.forEach((item) => next.delete(item.id));
        return next;
      });
      await loadItems();
    }
    setBulkSaving(false);
  }

  async function updateStatus(item: UnavailableItem, status: UnavailableItem["status"]) {
    if (!supabase || profile.role !== "admin") return;
    setError("");
    const result = await supabase.from("unavailable_items")
      .update({ status })
      .eq("id", item.id)
      .select("id")
      .maybeSingle();
    if (result.error || !result.data) {
      setError("Could not update assessment status: " + (result.error?.message ?? "The report was not updated. Refresh the register and check your permissions."));
    } else {
      setNotice("Assessment status updated.");
      await loadItems();
    }
  }

  async function exportStockIntelligenceCsv() {
    if (!supabase || exporting || profile.role !== "admin") return;
    if (!exportFromDate || !exportToDate || exportFromDate > exportToDate) {
      setError("Choose a valid export date range. The From date must be on or before the To date.");
      return;
    }
    if (exportToDate > todayKey()) {
      setError("The export To date cannot be in the future.");
      return;
    }
    if (exportToDate < STOCK_INTELLIGENCE_START) {
      setError("Stock intelligence exports start from 14 October 2026, the operational launch date.");
      return;
    }

    setExporting(true);
    setError("");
    setNotice("");
    try {
      const pageSize = 1000;
      const exportItems: UnavailableItem[] = [];
      for (let offset = 0; ; offset += pageSize) {
        let query = supabase
          .from("unavailable_items")
          .select("id,visit_id,branch_id,item_name,brand_name,reported_on,recorded_at,resolved_at,created_by,status,image_path,branches(name)")
          .gte("reported_on", exportFromDate < STOCK_INTELLIGENCE_START ? STOCK_INTELLIGENCE_START : exportFromDate)
          .lte("reported_on", exportToDate)
          .order("reported_on", { ascending: false })
          .order("recorded_at", { ascending: false })
          .order("id", { ascending: true })
          .range(offset, offset + pageSize - 1);
        if (branchFilter !== "all") query = query.eq("branch_id", branchFilter);
        const result = await query;
        if (result.error) throw result.error;
        const page = (result.data ?? []) as unknown as UnavailableItem[];
        exportItems.push(...page);
        if (page.length < pageSize) break;
      }

      const flaggedVisits: StockVisit[] = [];
      for (let offset = 0; ; offset += pageSize) {
        let query = supabase
          .from("visits")
          .select("id,branch_id,visit_date,outcome,reason,unavailable_item_requested")
          .eq("unavailable_item_requested", true)
          .gte("visit_date", exportFromDate < STOCK_INTELLIGENCE_START ? STOCK_INTELLIGENCE_START : exportFromDate)
          .lte("visit_date", exportToDate)
          .order("visit_date", { ascending: false })
          .order("recorded_at", { ascending: false })
          .range(offset, offset + pageSize - 1);
        if (branchFilter !== "all") query = query.eq("branch_id", branchFilter);
        const result = await query;
        if (result.error) throw result.error;
        const page = (result.data ?? []) as StockVisit[];
        flaggedVisits.push(...page);
        if (page.length < pageSize) break;
      }

      const visitContexts: StockVisit[] = [];
      const visitIds = [...new Set(exportItems.map((item) => item.visit_id))];
      for (let index = 0; index < visitIds.length; index += 500) {
        const result = await supabase
          .from("visits")
          .select("id,branch_id,visit_date,outcome,reason,unavailable_item_requested")
          .in("id", visitIds.slice(index, index + 500));
        if (result.error) throw result.error;
        visitContexts.push(...((result.data ?? []) as StockVisit[]));
      }

      const visitById = new Map(visitContexts.map((visit) => [visit.id, visit]));
      const branchName = (branchId: string, fallback?: string | null) =>
        fallback ?? registerBranches.find((branch) => branch.id === branchId)?.name ?? "Branch unavailable";
      const isConfirmedStockout = (visit: StockVisit) =>
        visit.unavailable_item_requested &&
        (visit.outcome === "purchased" || (visit.outcome === "not_purchased" && visit.reason === "Item unavailable"));
      const columns = [
        "Record type", "Product name", "Preferred brand", "Branch", "Report date", "Visit date", "Reported time",
        "Visit outcome", "No-purchase reason", "Stockout classification", "Assessment status",
        "Resolved at", "Resolution time (hours)", "Photo attached", "Visit ID", "Report ID",
      ];
      const exportRows: string[][] = exportItems.map((item) => {
        const visit = visitById.get(item.visit_id);
        const verified = !!visit && isConfirmedStockout(visit);
        const visitOutcome = visit?.outcome === "purchased" ? "Purchase" : visit?.outcome === "not_purchased" ? "No purchase" : "Unknown";
        const classification = !visit || !visit.unavailable_item_requested
          ? "Data review required - visit flag missing"
          : !verified
            ? "Data review required - visit reason inconsistent"
            : visit.outcome === "purchased"
              ? "Partial purchase with stock gap"
              : "Complete stockout - no purchase";
        return [
          verified ? "Product report" : "Data-quality exception",
          item.item_name,
          item.brand_name ?? "",
          branchName(item.branch_id, item.branches?.name),
          item.reported_on,
          visit?.visit_date ?? "",
          new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(item.recorded_at)),
          visitOutcome,
          visit?.reason ?? "",
          classification,
          item.status === "pending" ? "Pending assessment" : item.status === "reviewed" ? "Reviewed" : "Resolved",
          item.resolved_at ?? "",
          item.resolved_at ? ((new Date(item.resolved_at).getTime() - new Date(item.recorded_at).getTime()) / 3600000).toFixed(2) : "",
          item.image_path ? "Yes" : "No",
          item.visit_id,
          item.id,
        ];
      });

      const itemVisitIds = new Set(exportItems.map((item) => item.visit_id));
      flaggedVisits.forEach((visit) => {
        if (itemVisitIds.has(visit.id)) return;
        const verified = isConfirmedStockout(visit);
        exportRows.push([
          verified ? "Stockout visit without product detail" : "Data-quality exception",
          "",
          branchName(visit.branch_id),
          "",
          visit.visit_date,
          "",
          visit.outcome === "purchased" ? "Purchase" : "No purchase",
          visit.reason ?? "",
          verified ? "Confirmed stockout visit - product not specified" : "Data review required - visit reason inconsistent",
          "",
          "",
          "",
          "",
          visit.id,
          "",
        ]);
      });

      if (exportRows.length === 0) {
        setNotice("No stock intelligence records were found for that date range and branch.");
        return;
      }

      const escapeCell = (value: string) => {
        const safe = /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
        return '"' + safe.replace(/"/g, '""') + '"';
      };
      const csv = "\uFEFF" + [columns, ...exportRows]
        .map((row) => row.map((cell) => escapeCell(String(cell ?? ""))).join(","))
        .join("\r\n");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `footlytics-stock-intelligence-${exportFromDate}-to-${exportToDate}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`Exported ${exportRows.length} stock intelligence records for ${exportFromDate} to ${exportToDate} as CSV. Data-quality exceptions and visits without product details are included for follow-up.`);
    } catch (exportError) {
      setError("Could not export stock intelligence: " + (exportError instanceof Error ? exportError.message : "Please try again."));
    } finally {
      setExporting(false);
    }
  }

  function exportStockIntelligencePdf() {
    if (profile.role !== "admin") return;
    const doc = new jsPDF({ unit: "mm", format: "a4" });
    const pageWidth = doc.internal.pageSize.getWidth();
    const margin = 16;
    const contentWidth = pageWidth - margin * 2;
    let y = 18;
    const branchLabel = branchFilter === "all"
      ? "All branches"
      : registerBranches.find((branch) => branch.id === branchFilter)?.name ?? "Selected branch";
    const periodStart = fromDate < STOCK_INTELLIGENCE_START ? STOCK_INTELLIGENCE_START : fromDate;
    const addSection = (heading: string) => {
      if (y > 260) { doc.addPage(); y = 18; }
      y += 5;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(12);
      doc.text(heading, margin, y);
      y += 7;
    };
    const addLine = (label: string, value: string | number) => {
      if (y > 275) { doc.addPage(); y = 18; }
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.text(String(label), margin, y);
      doc.setFont("helvetica", "bold");
      doc.text(String(value), pageWidth - margin, y, { align: "right" });
      y += 6;
    };
    const addWrapped = (value: string) => {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      const lines = doc.splitTextToSize(value, contentWidth);
      if (y + lines.length * 4.5 > 278) { doc.addPage(); y = 18; }
      doc.text(lines, margin, y);
      y += lines.length * 4.5 + 2;
    };

    doc.setFont("helvetica", "bold");
    doc.setFontSize(20);
    doc.text("FOOTLYTICS", margin, y);
    y += 8;
    doc.setFontSize(15);
    doc.text("Stock Intelligence Report", margin, y);
    y += 7;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.text(`Reporting period: ${periodStart} to ${toDate}`, margin, y);
    y += 5;
    doc.text(`Scope: ${branchLabel}`, margin, y);
    y += 5;
    doc.text(`Generated: ${new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" }).format(new Date())}`, margin, y);
    y += 4;
    doc.setDrawColor(190, 205, 194);
    doc.line(margin, y, pageWidth - margin, y);
    y += 4;

    addSection("Executive summary");
    addLine("Stockout visits", unavailableIntelligence.stockoutVisitCount);
    addLine("Verified product reports", unavailableIntelligence.statusCounts.total);
    addLine("No-purchase stockouts", unavailableIntelligence.noPurchaseStockouts);
    addLine("Partial purchases with stock gaps", unavailableIntelligence.partialPurchaseVisits);

    addSection("Assessment status");
    addLine("Pending", unavailableIntelligence.statusCounts.pending);
    addLine("Reviewed", unavailableIntelligence.statusCounts.reviewed);
    addLine("Resolved", unavailableIntelligence.statusCounts.resolved);
    addLine("Pending for more than 7 days", unavailableIntelligence.pendingOlderThan7Days);
    addLine("Resolved reports with tracked timestamps", unavailableIntelligence.resolvedWithTimestampCount);
    addLine("Median resolution time", formatResolutionHours(unavailableIntelligence.medianResolutionHours));

    addSection("Branch comparison");
    if (unavailableIntelligence.byBranch.length === 0) addWrapped("No branch stockout activity was recorded in this reporting period.");
    unavailableIntelligence.byBranch.forEach((branch) => {
      addLine(branch.name, `${branch.stockoutVisits} stockout visits`);
      addWrapped(`${branch.total} verified product reports, ${branch.pending} pending`);
    });

    addSection("Most reported item names");
    if (unavailableIntelligence.topProducts.length === 0) addWrapped("There are no verified item reports to rank for this period.");
    unavailableIntelligence.topProducts.forEach((item, index) => {
      addLine(`${index + 1}. ${item.name}${item.brand ? ` - ${item.brand}` : ""}`, `${item.visitCount} visits`);
      addWrapped(`${item.count} reports across ${item.dayCount} days and ${item.branchCount} branches`);
    });
    addSection("Repeated item reports");
    if (unavailableIntelligence.recurringProducts.length === 0) addWrapped("No item name was reported across multiple visits in this period.");
    unavailableIntelligence.recurringProducts.forEach((item) => {
      addLine(item.name, `${item.visitCount} visits`);
      addWrapped(`Reported on ${item.dayCount} days at ${item.branchLabels.join(", ") || item.branchCount + " branches"}`);
    });
    addSection("Items reported across branches");
    if (unavailableIntelligence.crossBranchProducts.length === 0) addWrapped("No matching item name was reported in more than one branch.");
    unavailableIntelligence.crossBranchProducts.forEach((item) => {
      addLine(item.name, `${item.branchCount} branches`);
      addWrapped(`Recorded across ${item.branchLabels.join(", ")} in ${item.visitCount} visits`);
    });
    addLine("Item names reported across multiple visits", unavailableIntelligence.repeatItemNameCount);
    addLine("Item names reported on multiple days", unavailableIntelligence.repeatAcrossDaysCount);
    addLine("Item names reported across branches", unavailableIntelligence.crossBranchItemCount);
    addLine("Reports linked to partial purchases", unavailableIntelligence.partialPurchaseReports);
    addLine("Reports linked to no-purchase stockouts", unavailableIntelligence.fullStockoutReports);
    addWrapped("Names are grouped only after trimming extra spaces and ignoring letter case. Different spellings, strengths and formulations remain separate. Repeated reports indicate recurring recorded visits, not units demanded or revenue lost.");

    addSection("Data quality checks");
    addLine("Stockout visits without linked product details", unavailableIntelligence.flaggedVisitsWithoutItems);
    addLine("Product reports with inconsistent visit classification", unavailableIntelligence.mismatchedItems);
    addLine("Flagged visits with a different no-purchase reason", unavailableIntelligence.flaggedVisitsWithOtherReason);
    addWrapped("These exceptions are shown for investigation and are excluded from verified product rankings where appropriate. Historical records have not been automatically changed.");

    addSection("Management notes");
    addWrapped("Use repeated product reports and branch patterns as prompts to check current stock records, purchasing history and supplier lead times. Report counts represent customer visits and product reports, not units of demand.");
    addWrapped("This report reflects the current Management Snapshot filters. Product names are grouped only by case-insensitive matching and whitespace normalisation. Similar names, strengths and formulations may still appear separately.");
    addWrapped("Resolution-time metrics include only reports moved into Resolved after reliable timestamp tracking was introduced. Existing resolved reports have no reconstructed resolution time and are excluded from the median.");
    addWrapped("This report uses Footlytics records only. It does not connect to or import data from the pharmacy sales or inventory platform. Any separate check against live stock or sales records is a manual management step outside Footlytics. This report does not calculate lost revenue or recommended order quantities.");

    const pageCount = doc.getNumberOfPages();
    for (let page = 1; page <= pageCount; page += 1) {
      doc.setPage(page);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor(110, 120, 112);
      doc.text(`Footlytics | Confidential management report | Page ${page} of ${pageCount}`, margin, 289);
    }
    doc.save(`footlytics-stock-intelligence-${periodStart}-to-${toDate}.pdf`);
    setNotice("Stock Intelligence PDF generated using the current Management Snapshot date and branch filters.");
  }

  async function exportCsv() {
    if (!supabase || exporting) return;
    if (!exportFromDate || !exportToDate || exportFromDate > exportToDate) {
      setError("Choose a valid export date range. The From date must be on or before the To date.");
      return;
    }
    if (exportToDate > todayKey()) {
      setError("The export To date cannot be in the future.");
      return;
    }

    setExporting(true);
    setError("");
    setNotice("");
    try {
      const exportRows: UnavailableItem[] = [];
      const pageSize = 1000;
      let offset = 0;
      let hasMore = true;

      while (hasMore) {
        let query = supabase
          .from("unavailable_items")
          .select("id,visit_id,branch_id,item_name,brand_name,reported_on,recorded_at,resolved_at,created_by,status,image_path,branches(name)")
          .gte("reported_on", exportFromDate)
          .lte("reported_on", exportToDate)
          .order("reported_on", { ascending: false })
          .order("recorded_at", { ascending: false })
          .range(offset, offset + pageSize - 1);
        if (profile.role !== "admin") query = query.eq("branch_id", activeBranchId!);
        else if (branchFilter !== "all") query = query.eq("branch_id", branchFilter);
        if (appliedSearch) query = query.ilike("item_name", `%${appliedSearch.replace(/[\\%_]/g, "\\$&")}%`);
        const result = await query;
        if (result.error) throw result.error;
        const page = (result.data ?? []) as unknown as UnavailableItem[];
        exportRows.push(...page);
        hasMore = page.length === pageSize;
        offset += page.length;
      }

      if (exportRows.length === 0) {
        setNotice("No unavailable-item reports were found for that export date range and the selected filters.");
        return;
      }

      const columns = ["Product name", "Preferred brand", "Branch", "Unavailable date", "Reported time", "Assessment status", "Resolved at", "Resolution time (hours)", "Photo attached"];
      const escapeCell = (value: string) => {
        // Prevent spreadsheet formulas from running when the CSV is opened.
        const safe = /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
        return '"' + safe.replace(/"/g, '""') + '"';
      };
      const rows = exportRows.map((item) => [
        item.item_name,
        item.brand_name ?? "",
        item.branches?.name ?? registerBranches.find((branch) => branch.id === item.branch_id)?.name ?? "Branch unavailable",
        item.reported_on,
        new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(item.recorded_at)),
        item.status === "pending" ? "Pending assessment" : item.status === "reviewed" ? "Reviewed" : "Resolved",
        item.resolved_at ?? "",
        item.resolved_at ? ((new Date(item.resolved_at).getTime() - new Date(item.recorded_at).getTime()) / 3600000).toFixed(2) : "",
        item.image_path ? "Yes" : "No",
      ]);
      const csv = "\uFEFF" + [columns, ...rows].map((row) => row.map((cell) => escapeCell(String(cell ?? ""))).join(",")).join("\r\n");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `footlytics-unavailable-items-${exportFromDate}-to-${exportToDate}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`Exported ${exportRows.length} unavailable-item report${exportRows.length === 1 ? "" : "s"} for ${exportFromDate} to ${exportToDate} as CSV.`);
    } catch (exportError) {
      setError("Could not export unavailable-item reports: " + (exportError instanceof Error ? exportError.message : "Please try again."));
    } finally {
      setExporting(false);
    }
  }

  const ownReport = (item: UnavailableItem) => item.created_by === userId;

  return (
    <section className="panel unavailable-panel">
      <div className="panel-heading">
        <div><p className="eyebrow">STOCK GAP MONITORING</p><h2>Unavailable items</h2></div>
        <span className="date-pill">Last 90 days</span>
      </div>
      <p className="panel-description">{profile.role === "admin" ? "Review unavailable-item reports across all branches or narrow the register to one branch. Each row represents one customer visit." : "Showing unavailable-item reports for your active branch only. Each row represents one customer visit."}</p>
      {profile.role === "admin" && <section className="unavailable-intelligence" aria-label="Unavailable-item intelligence">
        <div className="unavailable-intelligence-heading">
          <div><p className="eyebrow">MANAGEMENT SNAPSHOT</p><h3>Reported stock gaps</h3></div>
          <span>{fromDate < STOCK_INTELLIGENCE_START ? STOCK_INTELLIGENCE_START : fromDate} to {toDate}</span>
        </div>
        <p className="panel-description">Stock intelligence starts from 14 October 2026, the operational launch date, to keep earlier testing records out. Product rankings use only reports linked to visits flagged for unavailable items. Repeated reports can reflect repeat customer visits and should be checked against branch stock records.</p>
        <div className="unavailable-intelligence-kpis">
          <div><strong>{unavailableIntelligence.stockoutVisitCount.toLocaleString()}</strong><span>Stockout visits</span></div>
          <div><strong>{unavailableIntelligence.statusCounts.total.toLocaleString()}</strong><span>Verified product reports</span></div>
          <div><strong>{unavailableIntelligence.noPurchaseStockouts.toLocaleString()}</strong><span>No-purchase stockouts</span></div>
          <div><strong>{unavailableIntelligence.partialPurchaseVisits.toLocaleString()}</strong><span>Partial purchases with stock gaps</span></div>
        </div>
        <div className="unavailable-intelligence-status">
          <span>{unavailableIntelligence.statusCounts.pending.toLocaleString()} pending</span>
          <span>{unavailableIntelligence.statusCounts.reviewed.toLocaleString()} reviewed</span>
          <span>{unavailableIntelligence.statusCounts.resolved.toLocaleString()} resolved</span>
          <span>{unavailableIntelligence.pendingOlderThan7Days.toLocaleString()} pending over 7 days</span>
          <span>{unavailableIntelligence.resolvedWithTimestampCount.toLocaleString()} resolutions time-tracked</span>
          <span>Median resolution: {formatResolutionHours(unavailableIntelligence.medianResolutionHours)}</span>
        </div>
        {(unavailableIntelligence.flaggedVisitsWithoutItems > 0 || unavailableIntelligence.mismatchedItems > 0 || unavailableIntelligence.flaggedVisitsWithOtherReason > 0) && (
          <div className="unavailable-data-quality" role="status">
            <strong>Data checks need review</strong>
            <p>{unavailableIntelligence.flaggedVisitsWithoutItems.toLocaleString()} stockout visits have no linked product report. {unavailableIntelligence.mismatchedItems.toLocaleString()} product reports have inconsistent visit classification. {unavailableIntelligence.flaggedVisitsWithOtherReason.toLocaleString()} flagged visits have a different no-purchase reason. These records are excluded from product rankings until reviewed. No historical records have been changed.</p>
          </div>
        )}
        <div className="unavailable-intelligence-columns">
          <div>
            <h4>Reports by branch</h4>
            {unavailableIntelligence.byBranch.length === 0 ? <p className="corrections-empty">No reports in this date range.</p> : unavailableIntelligence.byBranch.map((branch) => <div className="unavailable-intelligence-row" key={branch.id}>
              <span>{branch.name}</span><strong>{branch.stockoutVisits} stockout visits</strong><small>{branch.total} product reports, {branch.pending} pending</small>
            </div>)}
          </div>
          <div>
            <h4>Most reported item names</h4>
            {unavailableIntelligence.topProducts.length === 0 ? <p className="corrections-empty">No verified item reports to rank yet.</p> : unavailableIntelligence.topProducts.map((item) => <div className="unavailable-intelligence-row" key={`${item.name.toLocaleLowerCase()}|${(item.brand ?? "").toLocaleLowerCase()}`}>
              <span>{item.name}{item.brand ? ` · ${item.brand}` : ""}</span><strong>{item.visitCount} {item.visitCount === 1 ? "visit" : "visits"}</strong><small>{item.count} reports, {item.dayCount} {item.dayCount === 1 ? "day" : "days"}, {item.branchCount} {item.branchCount === 1 ? "branch" : "branches"}</small>
            </div>)}
          </div>
        </div>
        <div className="unavailable-intelligence-columns">
          <div>
            <h4>Repeated item reports</h4>
            {unavailableIntelligence.recurringProducts.length === 0 ? <p className="corrections-empty">No item name has been reported across multiple visits in this period.</p> : unavailableIntelligence.recurringProducts.map((item) => <div className="unavailable-intelligence-row" key={`repeat|${item.name.toLocaleLowerCase()}|${(item.brand ?? "").toLocaleLowerCase()}`}>
              <span>{item.name}{item.brand ? ` · ${item.brand}` : ""}</span><strong>{item.visitCount} visits</strong><small>{item.dayCount} days, {item.branchLabels.join(", ") || item.branchCount + " branches"}</small>
            </div>)}
          </div>
          <div>
            <h4>Reported across branches</h4>
            {unavailableIntelligence.crossBranchProducts.length === 0 ? <p className="corrections-empty">No matching item name has been reported in more than one branch.</p> : unavailableIntelligence.crossBranchProducts.map((item) => <div className="unavailable-intelligence-row" key={`branches|${item.name.toLocaleLowerCase()}|${(item.brand ?? "").toLocaleLowerCase()}`}>
              <span>{item.name}{item.brand ? ` · ${item.brand}` : ""}</span><strong>{item.branchCount} branches</strong><small>{item.visitCount} visits, {item.branchLabels.join(", ")}</small>
            </div>)}
          </div>
        </div>
        <p className="panel-description">These are exact item-name matches after trimming extra spaces and ignoring letter case. Different spellings, strengths and formulations remain separate. Repeat reports are visit counts, not units sold or proof of demand. Check the original reports and branch stock records before making purchasing decisions.</p>
      </section>}
      {notice && <div className="notice" role="status"><Check size={15} />{notice}</div>}
      {error && <p className="error-message" role="alert">{error}</p>}
      <form className="unavailable-search" onSubmit={(event) => { event.preventDefault(); setAppliedSearch(searchInput.trim()); }}>
        <label className="history-date-field unavailable-search-name"><span><Search size={14} /> Search item name</span><input value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="e.g. Amoxicillin 500 mg" /></label>
        {profile.role === "admin" ? <label className="history-date-field"><span>Branch</span><select value={branchFilter} onChange={(event) => setBranchFilter(event.target.value)}><option value="all">All branches</option>{registerBranches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label> : <div className="history-date-field"><span>Active branch</span><strong>{branches.find((item) => item.id === activeBranchId)?.name ?? "No branch selected"}</strong></div>}
        <label className="history-date-field"><span><CalendarDays size={14} /> From date</span><input type="date" min={dateMinusDays(89)} max={todayKey()} value={fromDate} onChange={(event) => setFromDate(event.target.value)} /></label>
        <label className="history-date-field"><span>To date</span><input type="date" min={dateMinusDays(89)} max={todayKey()} value={toDate} onChange={(event) => setToDate(event.target.value)} /></label>
        <button className="primary-button unavailable-search-button" type="submit"><Search size={15} /> Search records</button>
      </form>
      <div className="history-toolbar"><span>Quick date range</span><div>
        <button className="secondary-button" type="button" onClick={() => { setFromDate(dateMinusDays(6)); setToDate(todayKey()); }}>Last 7 days</button>
        <button className="secondary-button" type="button" onClick={() => { setFromDate(dateMinusDays(29)); setToDate(todayKey()); }}>Last 30 days</button>
      </div></div>
      <div className="history-toolbar"><span>{loading ? "Loading records…" : `${filteredItems.length} report${filteredItems.length === 1 ? "" : "s"} found`}</span><div><button className="secondary-button" type="button" onClick={() => { setSearchInput(""); setAppliedSearch(""); setBranchFilter(profile.role === "admin" ? "all" : activeBranchId ?? ""); setStatusFilter("all"); setFromDate(dateMinusDays(89)); setToDate(todayKey()); setSelectedIds(new Set()); }}>Reset filters</button></div></div>
      <details className="admin-record-rollup unavailable-status-rollup"><summary><span className="admin-record-rollup-title"><strong>Assessment status</strong><small>Filter reports by review progress</small></span><span className="admin-record-rollup-meta">{statusFilter === "all" ? "All statuses" : statusFilter === "pending" ? "Pending assessment" : statusFilter === "reviewed" ? "Reviewed" : "Resolved"}</span></summary><div className="admin-record-rollup-content"><label className="history-date-field"><span>Show reports</span><select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)}><option value="all">All statuses</option><option value="pending">Pending assessment</option><option value="reviewed">Reviewed</option><option value="resolved">Resolved</option></select></label><p className="unavailable-filter-note">Applies to the selected date range, branch, and item-name filters.</p></div></details>
      {profile.role === "admin" && filteredItems.length > 0 && <div className="unavailable-bulk-toolbar">
        <label className="unavailable-select-all"><input type="checkbox" checked={filteredItems.every((item) => selectedIds.has(item.id))} onChange={(event) => toggleAllFiltered(event.target.checked)} aria-label={`Select all ${filteredItems.length} filtered unavailable-item reports`} /> <span>Select all {filteredItems.length} filtered</span></label>
        <span className="unavailable-selected-count">{filteredItems.filter((item) => selectedIds.has(item.id)).length} of {filteredItems.length} selected</span>
        <div className="unavailable-bulk-actions"><button className="secondary-button" type="button" disabled={bulkSaving || !filteredItems.some((item) => selectedIds.has(item.id))} onClick={() => void bulkUpdateStatus("reviewed")}>{bulkSaving ? "Updating…" : "Mark reviewed"}</button><button className="secondary-button" type="button" disabled={bulkSaving || !filteredItems.some((item) => selectedIds.has(item.id))} onClick={() => void bulkUpdateStatus("resolved")}>{bulkSaving ? "Updating…" : "Mark resolved"}</button><button className="unavailable-clear-selection" type="button" disabled={bulkSaving || selectedIds.size === 0} onClick={() => setSelectedIds(new Set())}>Clear</button></div>
      </div>}
      {filteredItems.length === 0 && !loading ? <div className="corrections-empty">No unavailable-item reports match these filters.</div> : (
        <div className="unavailable-record-list">
          {visibleItems.map((item) => (
            <article className={`unavailable-record${profile.role === "admin" && selectedIds.has(item.id) ? " selected" : ""}`} key={item.id}>
              {profile.role === "admin" && <label className="unavailable-record-select"><input type="checkbox" checked={selectedIds.has(item.id)} onChange={(event) => toggleSelected(item.id, event.target.checked)} aria-label={`Select ${item.item_name}`} /></label>}
              {item.photo_url && <a className="unavailable-record-photo" href={item.photo_url} target="_blank" rel="noreferrer"><img src={item.photo_url} alt={`Photo of ${item.item_name}`} loading="lazy" /></a>}
              <div className="unavailable-record-main">
                <div className="unavailable-record-title"><strong>{item.item_name}{item.brand_name ? ` · ${item.brand_name}` : ""}</strong><span className={`unavailable-status ${item.status}`}>{item.status === "pending" ? "Pending assessment" : item.status === "reviewed" ? "Reviewed" : "Resolved"}</span></div>
                <div className="unavailable-record-meta"><span>{item.branches?.name ?? registerBranches.find((branch) => branch.id === item.branch_id)?.name ?? "Branch unavailable"}</span><span>Unavailable on {displayDate(item.reported_on)}</span><span>Reported {new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit" }).format(new Date(item.recorded_at))}</span></div>
              </div>
              <div className="unavailable-record-actions">
                {(ownReport(item) || profile.role === "admin") && <button className="correction-edit" type="button" onClick={() => { setEditing(item); setEditName(item.item_name); setError(""); }}><Edit3 size={13} /> Correct</button>}
                {profile.role === "admin" && <label className="unavailable-status-control"><span className="sr-only">Assessment status</span><select value={item.status} onChange={(event) => void updateStatus(item, event.target.value as UnavailableItem["status"])}><option value="pending">Pending assessment</option><option value="reviewed">Reviewed</option><option value="resolved">Resolved</option></select></label>}
              </div>
            </article>
          ))}
        </div>
      )}
      {filteredItems.length > 10 && (
        <div className="history-toolbar unavailable-pagination">
          <span>Showing {Math.min(visibleItems.length, filteredItems.length)} of {filteredItems.length} reports</span>
          <div>
            {visibleItemCount < filteredItems.length && <button className="secondary-button" type="button" onClick={() => setVisibleItemCount((count) => Math.min(count + 10, filteredItems.length))}>Show more</button>}
            {visibleItemCount > 10 && <button className="secondary-button" type="button" onClick={() => setVisibleItemCount(10)}>Show less</button>}
          </div>
        </div>
      )}
      <section className="unavailable-export-panel" aria-label="Export reports">
        <div className="unavailable-export-heading">
          <div><p className="eyebrow">DOWNLOAD REPORTS</p><h3>Export stock and unavailable-item data</h3></div>
          <span>Choose dates below</span>
        </div>
        <p className="panel-description">The two CSV exports use the export date range below. The Stock Intelligence PDF uses the date range and branch currently selected in the Management Snapshot above.</p>
        <div className="unavailable-search unavailable-export-dates">
          <label className="history-date-field"><span><CalendarDays size={14} /> Export from</span><input type="date" max={todayKey()} value={exportFromDate} onChange={(event) => setExportFromDate(event.target.value)} /></label>
          <label className="history-date-field"><span>Export to</span><input type="date" max={todayKey()} value={exportToDate} onChange={(event) => setExportToDate(event.target.value)} /></label>
          <button className="secondary-button" type="button" onClick={() => { setExportFromDate(dateMinusDays(29)); setExportToDate(todayKey()); }} disabled={exporting}>Last 30 days</button>
        </div>
        <div className="unavailable-export-actions">
          {profile.role === "admin" && <>
          <article className="unavailable-export-card unavailable-export-card-pdf">
            <span className="unavailable-export-icon"><Download size={19} /></span>
            <div><h4>Stock Intelligence PDF</h4><p>Management-ready summary with key figures, branch comparison, product rankings, assessment status and data-quality notes.</p><small>Uses the Management Snapshot filters above.</small></div>
            <button className="primary-button" type="button" onClick={exportStockIntelligencePdf} disabled={loading || profile.role !== "admin"}>Export Stock Intelligence PDF</button>
          </article>
          <article className="unavailable-export-card unavailable-export-card-data">
            <span className="unavailable-export-icon"><Download size={19} /></span>
            <div><h4>Stock Intelligence CSV</h4><p>Detailed stockout dataset, including partial purchases, complete stockouts, visits without product details and data-quality exceptions.</p><small>Uses the export dates and selected branch.</small></div>
            <button className="secondary-button" type="button" onClick={() => void exportStockIntelligenceCsv()} disabled={exporting || !exportFromDate || !exportToDate || exportFromDate > exportToDate || exportToDate > todayKey() || exportToDate < STOCK_INTELLIGENCE_START}>{exporting ? "Preparing CSV…" : "Export Stock Intelligence CSV"}</button>
          </article>
          </>}
          <article className="unavailable-export-card unavailable-export-card-operational">
            <span className="unavailable-export-icon"><Download size={19} /></span>
            <div><h4>Unavailable Items CSV</h4><p>Individual unavailable-item reports for operational follow-up, including product name, branch, report date, assessment status and photo indicator.</p><small>Uses the export dates, branch and item-name search filters.</small></div>
            <button className="secondary-button" type="button" onClick={() => void exportCsv()} disabled={exporting || !exportFromDate || !exportToDate || exportFromDate > exportToDate || exportToDate > todayKey()}>{exporting ? "Preparing CSV…" : "Export Unavailable Items CSV"}</button>
          </article>
        </div>
      </section>
      <p className="history-footnote">The list shows up to 90 days of records, including today. Older reports remain stored for future analysis and aren't deleted by this filter.</p>
      {editing && (
        <div className="modal-backdrop" role="presentation">
          <form className="modal" role="dialog" aria-modal="true" aria-labelledby="edit-unavailable-title" onSubmit={saveEdit}>
            <button className="modal-close" type="button" disabled={saving} aria-label="Close correction" onClick={() => setEditing(null)}><X size={19} /></button>
            <p className="eyebrow">CORRECT REPORT</p><h2 id="edit-unavailable-title">Correct unavailable item</h2>
            <p className="modal-description">Only the product name can be changed by staff. Reports cannot be deleted.</p>
            <label className="field-label" htmlFor="edit-unavailable-name">Product name <span>Required</span></label>
            <input className="number-input" id="edit-unavailable-name" maxLength={180} required value={editName} onChange={(event) => setEditName(event.target.value)} />
            <button className="primary-button" type="submit" disabled={saving || !editName.trim()}>{saving ? "Saving…" : "Save correction"} <span>→</span></button>
          </form>
        </div>
      )}
    </section>
  );
}
