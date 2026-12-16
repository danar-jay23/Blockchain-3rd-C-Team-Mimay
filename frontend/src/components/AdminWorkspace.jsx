import PasswordField from "./PasswordField";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Blocks,
  Building2,
  Trash2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  Eye,
  FileText,
  Fingerprint,
  Home,
  LockKeyhole,
  LogOut,
  Menu,
  MessageCircle,
  Plus,
  Search,
  ShieldCheck,
  Users,
  WalletCards,
  X,
} from "lucide-react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { createPortal } from "react-dom";
import { apiBlob, money, shortHash, signOut } from "../lib/api";
import TenantDocumentsSection, { readTenantDocuments } from "./TenantDocumentsSection";
import {
  adminApi as api,
  ADMIN_DATA_CHANGED,
  AdminInteractionProvider,
  useAdminInteractions,
  useAdminSectionMessage,
} from "./AdminInteractions";

const precisePesoFormat = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
});

const fmtDate = (value) =>
  value
    ? new Date(value).toLocaleDateString("en-PH", {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : "Open-ended";
const billingMonth = (invoiceNumber, fallback = "") => {
  const match = /^BILL-(\d{4})(\d{2})-/.exec(String(invoiceNumber || ""));
  return match ? `${match[1]}-${match[2]}` : String(fallback || "").slice(0, 7);
};
const nextLeaseBillingMonth = (lease, billings) => {
  if (!lease?.startDate) return "";
  const latest = billings
    .filter((billing) => String(billing.leaseId) === String(lease.id)
      && /^BILL-\d{6}-/.test(String(billing.invoiceNumber || "")))
    .map((billing) => billingMonth(billing.invoiceNumber))
    .sort()
    .at(-1);
  if (!latest) return String(lease.startDate).slice(0, 7);
  const [year, month] = latest.split("-").map(Number);
  const next = new Date(Date.UTC(year, month, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}`;
};
const leaseBillingCoverage = (startDate, endDate, month) => {
  if (!startDate || !/^\d{4}-\d{2}$/.test(month || "")) return "Select a lease";
  const [year, startingMonth, day] = String(startDate).slice(0, 10).split("-").map(Number);
  const [chosenYear, chosenMonth] = month.split("-").map(Number);
  const offset = (chosenYear - year) * 12 + chosenMonth - startingMonth;
  if (offset < 0) return "Billing month is before the lease starts";
  const anniversary = (months) => {
    const first = new Date(Date.UTC(year, startingMonth - 1 + months, 1));
    const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(day, lastDay)));
  };
  const start = anniversary(offset);
  let end = new Date(anniversary(offset + 1).getTime() - 86400000);
  if (endDate) {
    const leaseEnd = new Date(`${String(endDate).slice(0, 10)}T00:00:00Z`);
    if (start > leaseEnd) return "Billing month is after the lease ends";
    if (leaseEnd < end) end = leaseEnd;
  }
  return `${fmtDate(start.toISOString().slice(0, 10))} - ${fmtDate(end.toISOString().slice(0, 10))}`;
};
const fmtDateTime = (value, showSeconds = false) =>
  value
    ? (() => {
        const timestamp = String(value);
        const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp);
        const date = new Date(
          hasTimezone
            ? timestamp
            : `${timestamp.replace(" ", "T")}Z`,
        );
        return date.toLocaleString("en-PH", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        second: showSeconds ? "2-digit" : undefined,
        hour12: true,
        timeZone: hasTimezone ? "Asia/Manila" : "UTC",
        });
      })()
    : "—";
const roomSlotsOpen = (room) => {
  if (room.availableSlots !== undefined && room.availableSlots !== null)
    return Math.max(0, Number(room.availableSlots) || 0);
  const capacity = Number(room.capacity);
  return Number.isFinite(capacity) && capacity > 0
    ? Math.max(0, capacity - Number(room.occupants || 0))
    : String(room.status || "")
          .trim()
          .toLowerCase() === "available"
      ? 1
      : 0;
};
const roomRentPerTenant = (room) =>
  Math.round(Math.round(Number(room.monthlyRate || 0) * 100) / Math.max(1, Number(room.capacity || 1))) / 100;

const canLeaseRoom = (room, currentRoomId) =>
  String(room.id) === String(currentRoomId) ||
  (["available", "occupied"].includes(
    String(room.status || "")
      .trim()
      .toLowerCase(),
  ) &&
    roomSlotsOpen(room) > 0);
const roomOptionName = (room) => {
  const savedName = String(room.name || "").trim();
  if (savedName) return savedName;
  const location = [room.building, room.category || room.floor]
    .map((value) => String(value || "").trim())
    .filter(Boolean);
  const code = String(room.roomCode || "").trim();
  const number = String(room.roomNumber || "").trim();
  const roomIdentifier = code && number ? `${code}-${number}` : code || number;
  if (roomIdentifier)
    location.push(
      /^room\s/i.test(roomIdentifier)
        ? roomIdentifier
        : `Room ${roomIdentifier}`,
    );
  return location.join(" - ") || `Room ${room.id}`;
};
const roomAvailabilityStatus = (room) => {
  const status = String(room.status || "")
    .trim()
    .toLowerCase();
  if (status === "available" || status === "occupied") {
    return roomSlotsOpen(room) > 0 ? "available" : "occupied";
  }
  return status;
};
const roomMatchesTab = (room, tab) => tab === "reserved"
  ? roomAvailabilityStatus(room) === "reserved" || Number(room.pendingApplications) > 0
  : roomAvailabilityStatus(room) === tab;
const roomOccupancyLabel = (room) =>
  roomAvailabilityStatus(room).replace(/^./, (letter) => letter.toUpperCase());

function RoomAvailabilityBadge({ room, pendingReservation = false }) {
  const status = pendingReservation ? "reserved" : roomAvailabilityStatus(room);
  const color = {
    available: "bg-emerald-50 text-emerald-700",
    reserved: "bg-amber-50 text-amber-700",
    maintenance: "bg-rose-50 text-rose-700",
  }[status] || "bg-stone-100 text-stone-600";
  return (
    <span className={`rounded-md px-2.5 py-1 text-xs capitalize ${color}`}>
      {status}
    </span>
  );
}

function readAdminSession(key, fallback = {}) {
  try {
    return JSON.parse(sessionStorage.getItem(`jolli_admin_${key}`)) || fallback;
  } catch {
    return fallback;
  }
}

function writeAdminSession(key, value) {
  try {
    sessionStorage.setItem(`jolli_admin_${key}`, JSON.stringify(value));
  } catch {
    /* Session storage can be unavailable in restricted browser contexts. */
  }
}

function useAdminNavigation() {
  const location = useLocation();
  const navigate = useNavigate();
  const activeKey = useRef(location.key);
  useEffect(() => {
    activeKey.current = location.key;
    return () => { activeKey.current = null; };
  }, [location.key]);

  function open(to, options = {}) {
    if (activeKey.current !== location.key) return;
    return navigate(to, {
      ...options,
      state: { ...options.state, adminPrevious: options.replace ? location.state?.adminPrevious : true },
    });
  }

  function back(fallback) {
    if (activeKey.current !== location.key) return;
    if (location.state?.adminPrevious) return navigate(-1);
    return navigate(fallback, { replace: true });
  }

  return [open, back];
}

function useAdminListHistory(section, defaults) {
  const location = useLocation();
  const navigate = useNavigate();
  const storageKey = `${section}_entry_${location.key}`;
  function readList() {
    return readAdminSession(storageKey, {
      ...defaults,
      ...readAdminSession(section),
      ...location.state?.adminListChange?.[section],
    });
  }
  const [entry, setEntry] = useState(() => ({ key: storageKey, list: readList() }));
  let current = entry;
  if (entry.key !== storageKey) {
    current = { key: storageKey, list: readList() };
    setEntry(current);
  }

  useEffect(() => {
    writeAdminSession(storageKey, current.list);
    writeAdminSession(section, current.list);
  }, [storageKey, section, current.list]);

  function setListField(name, value) {
    setEntry((previous) => {
      if (previous.key !== storageKey) return previous;
      const next = typeof value === "function" ? value(previous.list[name]) : value;
      if (Object.is(previous.list[name], next)) return previous;
      return { ...previous, list: { ...previous.list, [name]: next } };
    });
  }

  function changeListSection(fields) {
    if (Object.entries(fields).every(([name, value]) => Object.is(current.list[name], value))) return;
    navigate({ pathname: location.pathname, search: location.search }, {
      state: { ...location.state, adminPrevious: true, adminListChange: { [section]: { ...current.list, ...fields } } },
    });
  }

  return [current.list, setListField, changeListSection];
}

function useAdminOverlay(name) {
  const location = useLocation();
  const navigate = useNavigate();
  const activeKey = useRef(location.key);
  useEffect(() => {
    activeKey.current = location.key;
    return () => { activeKey.current = null; };
  }, [location.key]);
  const overlays = location.state?.adminOverlays;
  const value = overlays?.[name] ?? null;
  function setOverlay(next) {
    if (activeKey.current !== location.key) return;
    if (next == null) {
      if (value != null) navigate(-1);
      return;
    }
    navigate({ pathname: location.pathname, search: location.search }, {
      state: { ...location.state, adminListChange: undefined, adminPrevious: true, adminOverlays: { ...overlays, [name]: next } },
    });
  }
  return [value, setOverlay];
}

const navItems = [
  ["/admin", "Overview", Home],
  ["/admin/messages", "Messages", MessageCircle, "messages", "unread messages"],
  ["/admin/tenants", "Tenants", Users, "tenants", "pending tenants"],
  ["/admin/rooms", "Rooms", Building2, "rooms", "available rooms"],
  ["/admin/leases", "Leases", FileText, "leases", "new application leases"],
  ["/admin/billings", "Billings", CircleDollarSign, "billings", "billings with a balance"],
  ["/admin/payments", "Payments", WalletCards, "payments", "pending payment entries"],
  ["/admin/ledger", "Blockchain ledger", Blocks],
  ["/admin/activity-logs", "Activity logs", Activity],
  ["/admin/staff-accounts", "Staff accounts", Users],
];

const adminOnlyPages = ["/admin/activity-logs", "/admin/staff-accounts"];

function NewBadge() {
  return <span className="shrink-0 rounded-full border border-stone-300 bg-transparent px-2.5 py-1 text-xs font-semibold text-stone-600">New</span>;
}

function AdminNavIcon({ icon: Icon, size, count, description }) {
  return (
    <span className="relative flex shrink-0">
      <Icon size={size} aria-hidden="true" />
      {count > 0 && (
        <span
          className="absolute -right-1.5 -top-1.5 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-red-700 px-0.5 text-[8px] font-bold leading-none text-white"
          role="img"
          aria-label={`${count} ${description}`}
          title={`${count} ${description}`}
        >
          {count > 99 ? "99+" : count}
        </span>
      )}
    </span>
  );
}

function AdminFrame({ children, title }) {
  const { counts, confirm } = useAdminInteractions();
  const role = localStorage.getItem("jolli_role");
  const visibleNav = role === "admin"
    ? navItems : navItems.filter(([path]) => !adminOnlyPages.includes(path));
  const location = useLocation();
  const navigate = useNavigate();
  const username = localStorage.getItem("jolli_username") || "Administrator";
  const mobileNav = useRef(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  useEffect(() => {
    const storageKey = `jolli_admin_scroll_${location.key}_${location.pathname}${location.search}`;
    const savedY = Number(sessionStorage.getItem(storageKey) || 0);
    let restoring = savedY > 0;
    let stopped = false;
    const save = () => {
      if (!restoring)
        sessionStorage.setItem(storageKey, String(window.scrollY));
    };
    const cancelRestore = () => {
      stopped = true;
      restoring = false;
    };
    window.addEventListener("scroll", save, { passive: true });
    if (sessionStorage.getItem(storageKey) !== null) {
      const startedAt = Date.now();
      const restore = () => {
        if (stopped) return;
        window.scrollTo(0, savedY);
        if (
          Math.abs(window.scrollY - savedY) < 3 ||
          Date.now() - startedAt > 4000
        ) {
          restoring = false;
          return;
        }
        requestAnimationFrame(restore);
      };
      requestAnimationFrame(restore);
      const observer = new ResizeObserver(restore);
      observer.observe(document.documentElement);
      const cancelEvents = ["wheel", "touchstart", "pointerdown", "keydown"];
      cancelEvents.forEach((type) =>
        window.addEventListener(type, cancelRestore, { passive: true }),
      );
      const timeout = window.setTimeout(() => {
        stopped = true;
        restoring = false;
        observer.disconnect();
      }, 4100);
      return () => {
        stopped = true;
        window.clearTimeout(timeout);
        observer.disconnect();
        window.removeEventListener("scroll", save);
        cancelEvents.forEach((type) =>
          window.removeEventListener(type, cancelRestore),
        );
      };
    }
    return () => window.removeEventListener("scroll", save);
  }, [location.key, location.pathname, location.search]);
  useEffect(() => {
    mobileNav.current?.close();
  }, [location.key]);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 80rem)");
    const closeOnDesktop = () => {
      if (desktop.matches) mobileNav.current?.close();
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  async function logout() {
    if (signingOut || !(await confirm({
      title: "Sign out?",
      message: "You’ll need to sign in again to access the workspace.",
      confirmLabel: "Sign out",
    }))) return;
    setSigningOut(true);
    try {
      await signOut();
    } catch (error) {
      setSigningOut(false);
      await confirm({ title: "Sign-out failed", message: error.message, confirmLabel: "Close" });
      return;
    }
    navigate("/login");
  }
  const workspaceNav = (
    <nav aria-label="Workspace" className="space-y-1">
      {visibleNav.map(([href, label, Icon, countKey, description]) => (
        <Link
          key={href}
          to={href}
          onClick={() => mobileNav.current?.close()}
          aria-current={location.pathname === href ? "page" : undefined}
          replace={location.pathname === href && !location.search && !location.state?.adminOverlays}
          className={`flex items-center gap-3 rounded-xl px-3 py-3 text-sm ${location.pathname === href ? "bg-white/15 font-semibold text-white" : "text-white/70 hover:bg-white/10 hover:text-white"}`}
        >
          <AdminNavIcon
            icon={Icon}
            size={17}
            count={countKey ? counts[countKey] : undefined}
            description={description}
          />
          {label}
        </Link>
      ))}
    </nav>
  );
  return (
    <div
      className="admin-workspace min-h-screen bg-[#f6f7f5] xl:flex"
      onKeyDownCapture={(event) => {
        if (
          event.target instanceof HTMLInputElement &&
          event.target.type === "number" &&
          ["e", "E"].includes(event.key)
        ) {
          event.preventDefault();
        }
      }}
    >
      <aside className="hidden w-64 shrink-0 flex-col bg-[#173f33] p-5 text-white xl:flex">
        <Link to="/" className="flex items-center gap-3 px-2 py-3">
          <span className="grid size-10 place-items-center rounded-xl bg-white/10">
            <Building2 size={19} />
          </span>
          <span className="text-sm font-black tracking-[.12em]">
            JOLLI BHAUZ
          </span>
        </Link>
        <p className="mb-3 mt-9 px-3 text-[10px] font-bold uppercase tracking-[.2em] text-white/45">
          Workspace
        </p>
        {workspaceNav}
      </aside>
      <dialog
        id="mobile-workspace-menu"
        ref={mobileNav}
        aria-labelledby="mobile-workspace-heading"
        onClose={() => setMobileNavOpen(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) mobileNav.current.close();
        }}
        className="fixed inset-y-0 left-0 m-0 h-dvh max-h-none w-64 max-w-[85vw] bg-[#173f33] text-white shadow-xl backdrop:bg-black/45"
      >
        <div className="min-h-full p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 id="mobile-workspace-heading">
              <Link to="/" onClick={() => mobileNav.current?.close()}
                className="flex items-center gap-2 rounded-lg text-sm font-black tracking-[.08em] hover:text-white/80">
                <Building2 size={19} aria-hidden="true" /> JOLLI BHAUZ
              </Link>
            </h2>
            <button
              type="button"
              autoFocus
              onClick={() => mobileNav.current.close()}
              aria-label="Close workspace menu"
              className="grid size-10 place-items-center rounded-lg hover:bg-white/10"
            >
              <X size={19} />
            </button>
          </div>
          {workspaceNav}
        </div>
      </dialog>
      <main className="min-w-0 flex-1">
        <header className="flex items-center justify-between gap-3 border-b border-stone-200 bg-white px-3 py-3 sm:px-6 sm:py-4 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              onClick={() => {
                mobileNav.current.showModal();
                setMobileNavOpen(true);
              }}
              aria-label="Open workspace menu"
              aria-haspopup="dialog"
              aria-controls="mobile-workspace-menu"
              aria-expanded={mobileNavOpen}
              className="grid size-10 shrink-0 place-items-center rounded-lg border border-stone-200 text-stone-700 xl:hidden"
            >
              <Menu size={19} />
            </button>
            <div className="min-w-0">
              <p className="hidden text-xs text-stone-500 sm:block">
                Jolli BHauz / Workspace
              </p>
              <h1 className="truncate text-base font-semibold sm:mt-1 sm:text-xl">
                {title}
              </h1>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            <div className="max-w-24 text-right sm:max-w-40">
              <div className="truncate text-sm text-stone-600">{username}</div>
              <div className="text-xs capitalize text-stone-500">{role}</div>
            </div>
            <button
              onClick={logout}
              disabled={signingOut}
              aria-label="Sign out"
              className="flex items-center gap-2 rounded-full border border-stone-200 px-3 py-2 text-sm font-semibold hover:bg-stone-50 disabled:opacity-50 sm:px-4"
            >
              <LogOut size={15} />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </header>
        {children}
      </main>
    </div>
  );
}

function Stat({ label, value, caption, Icon, tone = "green" }) {
  const colors = {
    green: "bg-emerald-50 text-emerald-800",
    blue: "bg-sky-50 text-sky-800",
    orange: "bg-orange-50 text-orange-800",
    red: "bg-rose-50 text-rose-800",
    purple: "bg-violet-50 text-violet-800",
    sand: "bg-amber-50 text-amber-800",
  };
  return (
    <article className="rounded-2xl border border-stone-200/80 bg-white p-5">
      <div className="flex items-start justify-between">
        <span className="text-sm font-medium text-stone-500">{label}</span>
        <span
          className={`grid size-10 place-items-center rounded-xl ${colors[tone]}`}
        >
          <Icon size={19} />
        </span>
      </div>
      <p className="mt-4 text-2xl font-semibold tracking-tight">{value}</p>
      <p className="mt-1 text-xs text-stone-500">{caption}</p>
    </article>
  );
}

function TenantAvatar({ tenantId, profilePhotoUrl, name }) {
  const [photo, setPhoto] = useState("");
  useEffect(() => {
    if (!tenantId || !profilePhotoUrl) {
      setPhoto("");
      return;
    }
    const controller = new AbortController();
    let objectUrl = "";
    apiBlob(`/api/admin/tenants/${tenantId}/photo`, {
      signal: controller.signal,
    })
      .then((blob) => {
        if (!blob) return;
        objectUrl = URL.createObjectURL(blob);
        setPhoto(objectUrl);
      })
      .catch(() => {});
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [tenantId, profilePhotoUrl]);
  const initial = String(name || "T").trim().charAt(0).toUpperCase();
  return photo ? (
    <img
      src={photo}
      alt={`${name || "Tenant"} profile`}
      className="size-12 shrink-0 rounded-full border border-blue-600 object-cover"
    />
  ) : (
    <span className="grid size-12 shrink-0 place-items-center rounded-full border border-blue-600 bg-sky-50 font-medium text-blue-700">
      {initial}
    </span>
  );
}

function Dashboard() {
  const [summary, setSummary] = useState(null);
  const [expirations, setExpirations] = useState(null);
  const [messages, setMessages] = useState([]);
  const [messagesError, setMessagesError] = useState("");
  const [error, setError] = useState("");
  const [expirationsError, setExpirationsError] = useState("");
  useEffect(() => {
    let controller;
    function loadOverview() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      api("/api/admin/dashboard/summary", { signal })
        .then((data) => {
          if (signal.aborted) return;
          setSummary(data);
          setError("");
        })
        .catch((e) => { if (!signal.aborted) setError(e.message); });
      api("/api/admin/dashboard/upcoming-expirations", { signal })
        .then((rows) => {
          if (signal.aborted) return;
          setExpirations(rows);
          setExpirationsError("");
        })
        .catch((e) => { if (!signal.aborted) setExpirationsError(e.message); });
    }
    loadOverview();
    window.addEventListener(ADMIN_DATA_CHANGED, loadOverview);
    window.addEventListener("focus", loadOverview);
    return () => {
      window.removeEventListener(ADMIN_DATA_CHANGED, loadOverview);
      window.removeEventListener("focus", loadOverview);
      controller?.abort();
    };
  }, []);
  useEffect(() => {
    let controller;
    function loadMessages() {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      api("/api/admin/dashboard/recent-messages", { signal: request.signal })
        .then((rows) => {
          if (request.signal.aborted) return;
          setMessages(rows);
          setMessagesError("");
        })
        .catch((error) => {
          if (!request.signal.aborted) setMessagesError(error.message);
        });
    }
    loadMessages();
    window.addEventListener(ADMIN_DATA_CHANGED, loadMessages);
    window.addEventListener("focus", loadMessages);
    return () => {
      window.removeEventListener(ADMIN_DATA_CHANGED, loadMessages);
      window.removeEventListener("focus", loadMessages);
      controller?.abort();
    };
  }, []);
  const m = summary || {};
  const expectedMonthlyRent = Number(m.expectedMonthlyRent || 0);
  const collectionPercent = expectedMonthlyRent > 0
    ? Math.round(1000 * Number(m.monthlyCollections || 0) / expectedMonthlyRent) / 10
    : 0;
  return (
    <AdminFrame title="Overview">
      <div className="mx-auto max-w-7xl p-5 sm:p-8">
        <div className="mb-6 grid gap-4 xl:grid-cols-[1.35fr_1fr_1fr]">
          <section className="rounded-2xl bg-blue-700 p-6 text-white">
            <p className="text-xl font-semibold">
              Welcome back, {localStorage.getItem("jolli_username") || "Admin"}.
            </p>
            <p className="mt-2 text-sm text-white/75">
              Here is what is happening across your property this month.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Link
                to="/admin/billings"
                className="rounded-lg bg-white px-4 py-2.5 text-sm font-semibold text-blue-800"
              >
                Review billing
              </Link>
              <Link
                to="/admin/tenants"
                className="rounded-lg border border-white/40 px-4 py-2.5 text-sm font-semibold text-white"
              >
                Manage tenants
              </Link>
            </div>
          </section>
          <article className="rounded-2xl border border-stone-200 bg-white p-5">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">
                Monthly collections
              </p>
              <span className="grid size-10 place-items-center rounded-full bg-emerald-50 text-emerald-700">
                <WalletCards size={18} />
              </span>
            </div>
            <p className="mt-3 text-3xl font-semibold">
              {summary ? precisePesoFormat.format(m.monthlyCollections) : "—"}
            </p>
            <p className="mt-2 text-sm text-stone-500">
              {!summary ? "Loading collection totals…" : expectedMonthlyRent > 0 ? `${collectionPercent}% of expected monthly rent` : "No active monthly rent target"}
            </p>
            <div className="mt-4 h-1.5 rounded-full bg-stone-100">
              <div
                className="h-full rounded-full bg-emerald-500"
                style={{ width: `${Math.min(100, Math.max(0, collectionPercent))}%` }}
              />
            </div>
          </article>
          <article className="rounded-2xl border border-stone-200 bg-white p-5">
            <div className="flex h-10 items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">
                Occupancy
              </p>
            </div>
            <p className="mt-3 text-3xl font-semibold">
              {summary ? `${m.occupancyPercent}%` : "-"}
            </p>
            <p className="mt-2 text-sm text-stone-500">
              {summary ? `${m.occupiedRooms} of ${m.totalRooms} rooms occupied` : error ? "Occupancy could not be loaded." : "Loading occupancy."}
            </p>
            <div className="mt-4 h-1.5 rounded-full bg-stone-100">
              <div
                className="h-full rounded-full bg-blue-600"
                style={{ width: `${Math.min(100, m.occupancyPercent || 0)}%` }}
              />
            </div>
          </article>
        </div>
        {error && (
          <p className="mb-4 rounded-xl bg-red-50 p-4 text-sm text-red-700">
            {error} — run the database upgrade script if dashboard tables or
            columns are missing.
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Stat
            label="Net income"
            value={summary ? precisePesoFormat.format(m.netIncome) : "—"}
            caption="Collections less expenses"
            Icon={CircleDollarSign}
          />
          <Stat
            label="Total tenants"
            value={m.totalTenants ?? "-"}
            caption="Current tenant records"
            Icon={Users}
            tone="blue"
          />
          <Stat
            label="Rooms with vacancies"
            value={m.availableRooms ?? "-"}
            caption="Includes shared rooms with open slots"
            Icon={Building2}
          />
          <Stat
            label="Outstanding"
            value={summary ? precisePesoFormat.format(m.outstanding) : "—"}
            caption="Total unpaid billing balances"
            Icon={CircleDollarSign}
            tone="orange"
          />
        </div>
        <div className="mt-6 grid items-start gap-5 xl:grid-cols-[1.2fr_.8fr]">
          <section className="overflow-hidden rounded-2xl border border-stone-200 bg-white">
            <div className="flex items-center justify-between border-b px-5 py-4">
              <h2 className="font-semibold">Upcoming lease expirations</h2>
              <Link
                to="/admin/leases"
                className="rounded-lg border px-3 py-2 text-sm text-stone-600 hover:bg-stone-50"
              >
                View all
              </Link>
            </div>
            {expirationsError ? (
              <p role="alert" className="p-6 text-sm text-red-700">{expirationsError}</p>
            ) : !expirations ? (
              <p className="p-6 text-sm text-stone-500">Loading lease expirations.</p>
            ) : expirations.length === 0 ? (
              <p className="p-6 text-sm text-stone-500">
                No active leases expire in the next 30 days.
              </p>
            ) : (
              <div className="divide-y">
                {expirations.map((row) => {
                  const endDate = new Date(row.endDate);
                  const daysRemaining = row.daysRemaining;
                  return (
                    <div
                      key={row.leaseId}
                      className="flex items-center justify-between gap-4 border-b px-5 py-4 last:border-b-0"
                    >
                      <div className="flex min-w-0 items-center gap-4">
                        <TenantAvatar
                          tenantId={row.tenantId}
                          profilePhotoUrl={row.profilePhotoUrl}
                          name={row.tenantName}
                        />
                        <div className="min-w-0">
                          <Link
                            to={`/admin/leases?lease=${encodeURIComponent(row.leaseId)}&view=detail`}
                            state={{ adminPrevious: true }}
                            className="font-medium text-stone-900 hover:text-blue-700"
                          >
                            {row.tenantName}
                          </Link>
                          <p className="mt-1 truncate text-sm text-stone-500">
                            {row.roomName}
                          </p>
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-semibold">
                          {row.endDate && Number.isFinite(endDate.getTime()) ? endDate.toLocaleDateString("en-PH", {
                            month: "short",
                            day: "numeric",
                            timeZone: "Asia/Manila",
                          }) : "Date unavailable"}
                        </p>
                        <p className="text-xs text-stone-500">
                          {daysRemaining === 0 ? "Expires today" : Number.isInteger(daysRemaining)
                            ? `${daysRemaining} ${daysRemaining === 1 ? "day" : "days"} from now` : ""}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
          <section className="overflow-hidden rounded-2xl border border-stone-200 bg-white">
            <div className="flex items-center justify-between border-b px-5 py-4">
              <h2 className="font-semibold">Recent messages</h2>
              <Link to="/admin/messages" className="rounded-lg border px-3 py-2 text-sm text-stone-600 hover:bg-stone-50">
                View all
              </Link>
            </div>
            {messagesError ? (
              <p role="alert" className="p-6 text-sm text-red-700">{messagesError}</p>
            ) : messages.length === 0 ? (
              <p className="p-6 text-sm text-stone-500">
                No messages received yet.
              </p>
            ) : (
              <div className="divide-y">
                {messages.map((item) => (
                  <Link
                    key={item.id}
                    to={`/admin/messages?message=${encodeURIComponent(item.id)}`}
                    className="flex items-center gap-4 px-5 py-4 transition-colors hover:bg-blue-50 active:bg-blue-100 focus-visible:bg-blue-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600"
                  >
                    <span className="grid size-10 shrink-0 place-items-center rounded-full border border-blue-100 bg-blue-50 text-blue-700">
                      <MessageCircle size={17} aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{item.fullName}</p>
                      {(item.concern || item.email || item.phone) && (
                        <p className="truncate text-sm text-stone-500">{item.concern || item.email || item.phone}</p>
                      )}
                    </div>
                    {item.contacted ? (
                      <span className="shrink-0 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-800">Contacted</span>
                    ) : item.unread ? (
                      <NewBadge />
                    ) : null}
                  </Link>
                ))}
              </div>
            )}
          </section>
        </div>
        <p className="mt-6 text-center text-xs text-stone-400">
          Jolli BHauz Admin · Property overview
        </p>
      </div>
    </AdminFrame>
  );
}

function MessagesPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const messageId = new URLSearchParams(location.search).get("message");
  const [messages, setMessages] = useState(null);
  const [{ query }, setList] = useAdminListHistory("messages", { query: "" });
  const [error, setError] = useState("");
  const [viewError, setViewError] = useAdminSectionMessage("message-view");
  const selected = messages?.find((message) => String(message.id) === messageId);
  const unreadId = selected?.unread ? selected.id : null;

  useEffect(() => {
    const controller = new AbortController();
    api("/api/admin/messages", { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setMessages(data);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, []);

  function updateMessage(id, changes) {
    setMessages((rows) => rows?.map((row) => row.id === id ? { ...row, ...changes } : row));
  }

  useEffect(() => {
    if (unreadId === null) return;
    api(`/api/admin/messages/${encodeURIComponent(unreadId)}/viewed`, { method: "PUT" })
      .then(() => updateMessage(unreadId, { unread: false }))
      .catch((error) => setViewError(error.message));
  }, [unreadId]);

  function closeMessage() {
    if (location.state?.fromMessagesList) navigate(-1);
    else navigate("/admin/messages", { replace: true });
  }

  return (
    <AdminFrame title="Messages">
      <div className="mx-auto max-w-7xl p-5 sm:p-8">
        <DataTable
          rows={messages ?? []}
          query={query}
          onQueryChange={(value) => setList("query", value)}
          searchHint="Search messages…"
          searchMessage={error || (!messages ? "Loading messages…" : "")}
          empty="No messages received yet."
          selectedId={messageId}
          paginationLabel="Messages pagination"
          historySection="messages-table"
          tableMinWidth="min-w-[640px]"
          columns={[
            {
              key: "fullName",
              label: "Guest",
              render: (row) => (
                <>
                  <p className="font-medium">{row.fullName}</p>
                  <p className="mt-1 text-xs text-stone-500">{fmtDateTime(row.createdAt)}</p>
                </>
              ),
            },
            {
              key: "contact",
              label: "Contact",
              render: (row) => (
                <div className="space-y-1 break-words">
                  {row.phone && <p>{row.phone}</p>}
                  {row.email && <p>{row.email}</p>}
                  {!row.phone && !row.email && "—"}
                </div>
              ),
            },
            {
              key: "concern",
              label: "Type",
              widthClassName: "w-28 md:w-48",
              render: (row) => row.concern ? (
                <span className="inline-block break-words rounded-md bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700">{row.concern}</span>
              ) : "—",
            },
            {
              key: "message",
              label: "Message",
              width: "7rem",
              center: true,
              render: (row) => (
                <Link
                  to={`/admin/messages?message=${encodeURIComponent(row.id)}`}
                  state={{ fromMessagesList: true }}
                  aria-label={`View message from ${row.fullName}`}
                  className="inline-flex rounded-lg border px-3 py-2 font-medium text-blue-700 hover:bg-blue-50"
                >
                  View
                </Link>
              ),
            },
          ]}
        />
        {messageId !== null && (
          <MessageDialog
            key={messageId}
            message={selected}
            error={error || (messages && !selected ? "Message was not found." : "")}
            viewError={viewError}
            onClose={closeMessage}
            onReplied={(id) => updateMessage(id, { unread: false, contacted: true })}
          />
        )}
      </div>
    </AdminFrame>
  );
}

function MessageDialog({ message, error, viewError, onClose, onReplied }) {
  const { confirm } = useAdminInteractions();
  const dialogRef = useRef(null);
  const sending = useRef(false);
  const [replyOpen, setReply] = useAdminOverlay("message-reply");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [sendError, setSendError] = useAdminSectionMessage("message-reply");
  const recipient = message?.email?.trim() || "";
  const canReply = /^[^\s@,;<>]+@[^\s@,;<>]+$/.test(recipient);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog.open) dialog.showModal();
  }, []);

  async function sendReply(event) {
    event.preventDefault();
    if (!canReply || sending.current) return;
    const form = new FormData(event.currentTarget);
    const subject = String(form.get("subject") ?? "").trim();
    const body = String(form.get("body") ?? "").trim();
    if (!subject || !body) {
      setSendError("Enter a subject and a reply.");
      return;
    }
    sending.current = true;
    setSendError("");
    try {
      if (!(await confirm({ title: `Send reply to ${recipient}?`, confirmLabel: "Send reply" }))) return;
      setBusy(true);
      await api(`/api/admin/messages/${encodeURIComponent(message.id)}/reply`, {
        method: "POST",
        body: JSON.stringify({ subject, body }),
      });
      onReplied(message.id);
      setSent(true);
      setReply(null);
    } catch (error) {
      setSendError(error.message);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function closeDialog() {
    if (busy) return;
    if (replyOpen) setReply(null);
    else dialogRef.current.close();
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="guest-message-title"
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault();
        closeDialog();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) closeDialog();
      }}
      className="m-auto max-h-[85vh] w-11/12 max-w-2xl overflow-y-auto rounded-2xl border border-stone-200 bg-white shadow-xl backdrop:bg-black/40"
    >
      <header className="flex items-start justify-between gap-4 border-b p-5 sm:px-6">
        <div>
          <h2 id="guest-message-title" className="text-lg font-semibold">
            {message ? `Message from ${message.fullName}` : "Guest message"}
          </h2>
          {message && <p className="mt-1 text-sm text-stone-500">{fmtDateTime(message.createdAt)}</p>}
        </div>
        <button type="button" onClick={closeDialog} disabled={busy} aria-label={replyOpen ? "Close reply" : "Close message"} className="grid size-9 shrink-0 place-items-center rounded-lg enabled:hover:bg-stone-100 disabled:opacity-50">
          <X size={18} />
        </button>
      </header>
      {message ? (
        <div className="space-y-4 p-5 text-sm sm:p-6">
          {viewError && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-amber-900">Could not mark this message as viewed. {viewError}</p>}
          {(message.email || message.phone || message.concern) && (
            <dl className="flex flex-wrap gap-x-6 gap-y-2 text-stone-600">
              {[["Email", message.email], ["Phone", message.phone], ["Type", message.concern]]
                .filter(([, value]) => value)
                .map(([label, value]) => (
                  <div key={label} className="min-w-0 break-words">
                    <dt className="text-xs font-semibold text-stone-700">{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
            </dl>
          )}
          <p className="whitespace-pre-wrap break-words rounded-xl bg-stone-50 p-4 leading-6 text-stone-800">
            {message.message}
          </p>
          {replyOpen ? (
            <form onSubmit={sendReply} className="space-y-3 border-t pt-4">
              <label className="block font-medium text-stone-700">
                Subject
                <input name="subject" defaultValue="Jolli BHauz response to your message" maxLength={200} required disabled={busy} className="mt-1 w-full rounded-lg border px-3 py-2" />
              </label>
              <label className="block font-medium text-stone-700">
                Reply to {recipient}
                <textarea name="body" rows={4} maxLength={10000} required disabled={busy} className="mt-1 w-full rounded-lg border px-3 py-2" />
              </label>
              {sendError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{sendError}</p>}
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" onClick={() => setReply(null)} disabled={busy} className="rounded-lg border px-4 py-2 enabled:hover:bg-stone-50 disabled:opacity-50">Cancel reply</button>
                <button type="submit" disabled={busy} className="rounded-lg bg-blue-700 px-4 py-2 font-medium text-white enabled:hover:bg-blue-800 disabled:opacity-50">{busy ? "Sending…" : "Send reply"}</button>
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-3">
              {sent && <p role="status" className="mr-auto text-emerald-800">Reply sent.</p>}
              {!canReply && <span className="text-stone-500">A valid email address is needed to reply.</span>}
              <button type="button" disabled={!canReply || busy} onClick={() => { setSent(false); setReply(true); }} className="rounded-lg bg-blue-700 px-4 py-2 font-medium text-white enabled:hover:bg-blue-800 disabled:opacity-50">{message.contacted ? "Reply again" : "Reply"}</button>
            </div>
          )}
        </div>
      ) : (
        <p className="p-5 text-sm text-stone-600" role={error ? "alert" : "status"}>{error || "Loading message…"}</p>
      )}
    </dialog>
  );
}

function DataTable({
  columns,
  rows,
  searchHint,
  empty,
  query,
  onQueryChange,
  searchMessage,
  selectedId,
  spreadControls = false,
  paginationLabel = "Ledger pagination",
  historySection,
  tableMinWidth,
}) {
  const [{ page, pageSize }, setList, changeListSection] = useAdminListHistory(historySection, { page: 0, pageSize: 10 });
  const setPage = (value) => setList("page", value);
  const setPageSize = (value) => setList("pageSize", value);
  const search = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      rows.filter((row) =>
        JSON.stringify(row).toLowerCase().includes(search),
      ),
    [rows, search],
  );
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, pageCount - 1);
  const start = currentPage * pageSize;
  const end = Math.min(start + pageSize, filtered.length);
  return (
    <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white">
      <div className={`flex flex-wrap items-center gap-3 border-b p-4 ${spreadControls ? "justify-between" : "justify-start"}`}>
        <label className={`flex items-center gap-2 text-sm text-stone-500 ${spreadControls ? "" : "order-2"}`}>
          Show{" "}
          <select
            value={pageSize}
            onChange={(event) => {
              setPageSize(Number(event.target.value));
              setPage(0);
            }}
            className="rounded-lg border px-3 py-2"
          >
            <option>10</option>
            <option>25</option>
            <option>50</option>
          </select>
        </label>
        <div className="order-1 flex items-center gap-2 rounded-lg border px-3 py-2">
          <Search size={15} className="text-stone-400" />
          <input
            value={query}
            onChange={(event) => {
              onQueryChange(event.target.value);
              setPage(0);
            }}
            placeholder={searchHint}
            className="w-48 text-sm outline-none"
          />
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className={`w-full text-left text-sm ${tableMinWidth ?? (columns.some((col) => col.width) ? "min-w-[1100px]" : "min-w-[720px]")}`}>
          {columns.some((col) => col.width || col.widthClassName) && (
            <colgroup>
              {columns.map((col) => <col key={col.key} className={col.widthClassName} style={{ width: col.width }} />)}
            </colgroup>
          )}
          <thead className="bg-stone-50 text-xs uppercase tracking-wide text-stone-500">
            <tr>
              {columns.map((col) => (
                <th key={col.key} className={`px-5 py-3 font-semibold ${col.center ? "text-center" : ""} ${col.nowrap ? "whitespace-nowrap" : ""}`}>
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {filtered.slice(start, end).map((row, index) => (
              <tr key={row.id || index} className={String(row.id) === selectedId ? "bg-blue-50" : "hover:bg-stone-50/70"}>
                {columns.map((col) => (
                  <td key={col.key} className={`px-5 py-4 ${col.center ? "text-center" : ""} ${col.nowrap ? "whitespace-nowrap" : ""}`}>
                    {col.render ? col.render(row) : row[col.key] || "—"}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {filtered.length === 0 && (
          <p className="p-10 text-center text-sm text-stone-500">
            {searchMessage || (search ? "No matching records." : empty)}
          </p>
        )}
      </div>
      <TablePagination label={paginationLabel} page={currentPage} pageSize={pageSize} total={filtered.length} onPageChange={(value) => changeListSection({ page: value })} />
    </div>
  );
}

function TablePagination({ label, page, pageSize, total, onPageChange, busy }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3 text-sm text-stone-500">
      <span aria-live="polite">
        Showing {total ? page * pageSize + 1 : 0} to {Math.min((page + 1) * pageSize, total)} of {total} records
      </span>
      <nav aria-label={label} className="flex items-center gap-2">
        <button
          type="button"
          disabled={busy || page === 0}
          onClick={() => onPageChange(page - 1)}
          className="rounded border px-3 py-2 disabled:opacity-40"
        >
          Previous
        </button>
        <span>{page + 1} / {pages}</span>
        <button
          type="button"
          disabled={busy || page + 1 >= pages}
          onClick={() => onPageChange(page + 1)}
          className="rounded border px-3 py-2 disabled:opacity-40"
        >
          Next
        </button>
      </nav>
    </div>
  );
}

function Panel({ title, action, children }) {
  return (
    <section className="overflow-hidden rounded-2xl border border-stone-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
        <div>
          <h2 className="font-semibold">{title}</h2>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function paymentVoidPath(leaseId, paymentId) {
  return "/api/admin/leases/" + encodeURIComponent(leaseId) + "/payments/" + encodeURIComponent(paymentId) + "/void";
}

function paymentRestorePath(leaseId, paymentId) {
  return "/api/admin/leases/" + encodeURIComponent(leaseId) + "/payments/" + encodeURIComponent(paymentId) + "/restore";
}

function TenantPageEnhanced() {
  const { confirm, counts } = useAdminInteractions();
  const location = useLocation();
  const [navigate, goBack] = useAdminNavigation();
  const returnToPayments =
    new URLSearchParams(location.search).get("from") === "payments";
  const tenantReturnParams = new URLSearchParams(location.search);
  const returnToBillings = tenantReturnParams.get("from") === "billings";
  const returnToLeases = tenantReturnParams.get("from") === "leases";
  const returnToRoom = tenantReturnParams.get("from") === "room" && Boolean(tenantReturnParams.get("roomId"));
  const returnRoomId = tenantReturnParams.get("roomId");
  const returnToLease =
    tenantReturnParams.get("from") === "lease" &&
    Boolean(tenantReturnParams.get("leaseId"));
  const returnLeaseId = tenantReturnParams.get("leaseId");
  const [{ statusFilter, query, pageSize, page }, setList, changeListSection] = useAdminListHistory("tenants", {
    statusFilter: "active",
    query: "",
    pageSize: 10,
    page: 0,
  });
  const setQuery = (value) => setList("query", value);
  const setPage = (value) => setList("page", value);
  const setPageSize = (value) => setList("pageSize", value);
  const [rows, setRows] = useState([]);
  const [rooms, setRooms] = useState([]);
  const show = tenantReturnParams.get("create") === "1";
  function setShow(open) {
    if (open) navigate("/admin/tenants?create=1");
    else goBack("/admin/tenants");
  }
  const [createLogin, setCreateLogin] = useState(false);
  const [profile, setProfile] = useState(null);
  const [pageMode, setPageMode] = useState("list");
  const [openActions, setOpenActions] = useState(null);
  const [menuPosition, setMenuPosition] = useState(null);
  const actionButtons = useRef(new Map());
  const tenantListSection = `list:${statusFilter}`;
  const tenantSection = show ? "create" : tenantListSection;
  const [notice, setNotice, setNextNotice] = useAdminSectionMessage(tenantSection);
  const [error, setError] = useAdminSectionMessage(tenantSection);
  async function load(signal) {
    try {
      const data = await api("/api/admin/tenants", { signal });
      if (!signal?.aborted) setRows(data);
    } catch (e) {
      if (!signal?.aborted) setError(e.message);
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [counts.tenants, counts.unreadApplications]);
  useEffect(() => setOpenActions(null), [location.key]);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const id = params.get("tenant");
    if (!id) {
      setProfile(null);
      setPageMode("list");
      return;
    }
    const controller = new AbortController();
    api(`/api/admin/tenants/${encodeURIComponent(id)}`, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        setProfile(data);
        setPageMode(params.get("view") === "edit" ? "edit" : "profile");
        if (data.applicationUnread) {
          api(`/api/admin/tenants/${encodeURIComponent(id)}/application-viewed`, { method: "PUT" })
            .then(() => setRows((previous) => previous.map((row) =>
              row.id === data.id ? { ...row, applicationUnread: false } : row,
            )))
            .catch(() => {});
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [location.search]);
  useEffect(() => {
    if (show)
      api("/api/admin/lookups/rooms")
        .then(setRooms)
        .catch((e) => setError(e.message));
  }, [show]);
  useEffect(() => {
    if (openActions === null) return;
    const outside = (event) => {
      if (!event.target.closest("[data-tenant-action]")) setOpenActions(null);
    };
    const close = () => setOpenActions(null);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [openActions]);
  function toggleActions(id) {
    if (openActions === id) {
      setOpenActions(null);
      return;
    }
    const button = actionButtons.current.get(id);
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const menuHeight = 176;
    const top =
      window.innerHeight - rect.bottom < menuHeight + 12
        ? Math.max(8, rect.top - menuHeight - 6)
        : rect.bottom + 6;
    const left = Math.max(
      8,
      Math.min(rect.right - 152, window.innerWidth - 160),
    );
    setMenuPosition({ top, left });
    setOpenActions(id);
  }
  async function openTenant(row, mode) {
    setError("");
    setOpenActions(null);
    const from = mode === "edit" ? "&from=tenants" : "";
    navigate(
      `/admin/tenants?tenant=${encodeURIComponent(row.id)}&view=${mode === "edit" ? "edit" : "profile"}${from}`,
    );
  }
  async function removeTenant(row) {
    setOpenActions(null);
    setNotice("");
    setError("");
    if (Number(row.outstandingBalance) > 0) {
      await confirm({
        title: "Tenant cannot be deleted",
        message: `${row.fullName} has an outstanding balance of ${precisePesoFormat.format(row.outstandingBalance)}. Settle the balance before deleting this tenant.`,
        confirmLabel: "Close",
        acknowledgeOnly: true,
      });
      return;
    }
    if (!(await confirm({
      title: `Delete tenant ${row.fullName}?`,
      message: row.hasActiveLease
        ? "This will remove the tenant from the tenant list and end their active lease. Lease and financial history will be kept."
        : "This will remove the tenant from the tenant list. Lease and financial history will be kept.",
      confirmLabel: "Delete tenant",
      warning: true,
    }))) return;
    try {
      await api(`/api/admin/tenants/${row.id}`, { method: "DELETE" });
      setNotice(`${row.fullName} successfully deleted.`);
      await load();
    } catch (e) {
      setError(e.message);
    }
  }
  function applicationTarget(row) {
    if (row.status !== "pending" || !row.requestedRoom || !row.phone) return null;
    const matches = rows.filter((tenant) =>
      ["active", "inactive"].includes(tenant.status) && !tenant.hasActiveLease &&
      tenant.phone === row.phone && tenant.fullName.trim().toLowerCase() === row.fullName.trim().toLowerCase(),
    );
    return matches.length === 1 ? matches[0] : null;
  }
  async function moveApplication(row, target) {
    setOpenActions(null);
    setError("");
    setNotice("");
    if (!(await confirm({
      title: "Move application to the existing tenant?",
      message: `Confirm both records belong to the same person. Tenant #${target.id} (${target.fullName}) will move to Pending with this room request. The duplicate profile will be archived.`,
      confirmLabel: "Move application",
    }))) return;
    try {
      await api(`/api/admin/tenants/${row.id}/move-application/${target.id}`, { method: "POST" });
      setNotice("Room application moved to the existing tenant.");
      await load();
    } catch (e) {
      setError(e.message);
    }
  }
  async function save(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    const form = event.currentTarget,
      fd = new FormData(form),
      data = Object.fromEntries(fd.entries());
    if (
      createLogin &&
      form.elements.password.value !== form.elements.confirmPassword.value
    ) {
      setError("The passwords do not match.");
      return;
    }
    const socialAccounts = [...form.querySelectorAll("[data-social-row]")]
      .map((row) => ({
        platform: row.querySelector("[data-platform]").value,
        accountName: row.querySelector("[data-account-name]").value,
        profileUrl: row.querySelector("[data-profile-url]").value,
      }))
      .filter((item) => item.platform);
    const leaseEnabled = form.elements.initialLeaseEnabled.checked;
    data.createLogin = createLogin;
    if (!createLogin) {
      data.username = "";
      data.password = "";
    } else delete data.confirmPassword;
    data.socialAccounts = socialAccounts;
    data.initialLease = leaseEnabled
      ? {
          roomId: Number(form.elements.initialRoomId.value),
          moveInDate: form.elements.moveInDate.value,
          endDate: form.elements.leaseEndDate.value || null,
          generateBilling: form.elements.generateBilling.checked,
          addSecurityDeposit: form.elements.addSecurityDeposit.checked,
          notes: form.elements.leaseNotes.value,
        }
      : null;
    for (const key of [
      "initialLeaseEnabled",
      "initialRoomId",
      "moveInDate",
      "leaseEndDate",
      "generateBilling",
      "addSecurityDeposit",
      "leaseNotes",
    ])
      delete data[key];
    if (!(await confirm({ title: "Create tenant?", confirmLabel: "Create tenant" }))) return;
    try {
      const result = await api("/api/admin/tenants", {
        method: "POST",
        body: JSON.stringify(data),
      });
      const docs = readTenantDocuments(form).filter((doc) => doc.name && doc.file);
      let failedUploads = 0;
      for (const doc of docs) {
        const upload = new FormData();
        upload.append("documentName", doc.name);
        upload.append("file", doc.file);
        try {
          await api(`/api/admin/tenants/${result.tenantId}/documents`, {
            method: "POST",
            body: upload,
          });
        } catch {
          failedUploads++;
        }
      }
      let message = result.loginCreated
        ? `Tenant saved. Login account created for ${result.username}.`
        : "Tenant saved.";
      if (result.leaseId)
        message += ` Initial lease created${result.invoiceNumber ? ` with billing ${result.invoiceNumber}` : ""}.`;
      if (docs.length)
        message += ` ${docs.length - failedUploads} of ${docs.length} document${docs.length === 1 ? "" : "s"} uploaded.`;
      if (failedUploads)
        message +=
          " Some documents could not be uploaded; edit the tenant to retry.";
      setNextNotice(tenantListSection, message);
      if (result.loginCreated) {
        navigate(`/admin/tenants?tenant=${result.tenantId}&view=profile`);
      } else setShow(false);
      await load();
    } catch (err) {
      setError(err.message);
    }
  }
  if (pageMode === "profile" && profile)
    return (
      <AdminFrame title="Tenant profile">
        <TenantProfileView
          key={profile.id}
          tenant={profile}
          onDocumentRemoved={(id) => setProfile((current) => current?.id === profile.id
            ? { ...current, documents: current.documents.filter((doc) => doc.id !== id) }
            : current)}
          backLabel={
            returnToPayments
              ? "Back to payments"
              : returnToBillings
                ? "Back to billings"
              : returnToRoom
                ? "Back to room"
              : returnToLeases
                ? "Back to leases"
              : returnToLease
                ? "Back to lease"
                : "Back to tenants"
          }
          onBack={() =>
            goBack(
              returnToPayments
                ? "/admin/payments"
                : returnToBillings
                  ? "/admin/billings"
                : returnToRoom
                  ? `/admin/rooms?room=${encodeURIComponent(returnRoomId)}&view=details`
                : returnToLeases
                  ? "/admin/leases"
                : returnToLease
                  ? `/admin/leases?lease=${encodeURIComponent(returnLeaseId)}&view=detail`
                  : "/admin/tenants",
            )
          }
          onEdit={() =>
            navigate(
              `/admin/tenants?tenant=${encodeURIComponent(profile.id)}&view=edit&from=profile`,
            )
          }
        />
      </AdminFrame>
    );
  if (pageMode === "edit" && profile)
    return (
      <AdminFrame title="Edit tenant">
        <TenantEditView
          tenant={profile}
          onCancel={() =>
            goBack(
              new URLSearchParams(location.search).get("from") === "profile"
                ? `/admin/tenants?tenant=${encodeURIComponent(profile.id)}&view=profile`
                : "/admin/tenants",
            )
          }
          onPhotoRemoved={async () => {
            await load();
            setProfile(await api(`/api/admin/tenants/${profile.id}`));
          }}
          onSaved={async (result, loginCreated) => {
            if (loginCreated) {
              navigate(`/admin/tenants?tenant=${profile.id}&view=profile`);
              await load();
              return;
            }
            if (result.leaseId) setNextNotice(tenantListSection, "Tenant activated and lease created.");
            await load();
            goBack("/admin/tenants");
          }}
        />
      </AdminFrame>
    );
  const filteredRows = rows.filter(
    (row) =>
      row.status === statusFilter &&
      JSON.stringify(row).toLowerCase().includes(query.toLowerCase()),
  );
  const pageCount = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const visibleRows = filteredRows.slice(
    page * pageSize,
    (page + 1) * pageSize,
  );
  return (
    <AdminFrame title="Tenants">
      <div className="mx-auto max-w-7xl p-5 sm:p-8">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-semibold">Tenants</h2>
            <p className="mt-1 text-sm text-stone-500">
              Manage tenant profiles and account access.
            </p>
          </div>
          <button
            onClick={() => {
              setShow(!show);
              setError("");
            }}
            className="rounded-lg bg-blue-700 px-4 py-3 text-sm font-semibold text-white"
          >
            {!show && <Plus className="mr-2 inline" size={16} />}
            {show ? "Back to tenants" : "Add tenant"}
          </button>
        </div>
        {notice && (
          <p className="mb-4 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900">
            {notice}
          </p>
        )}
        {error && (
          <p className="mb-4 rounded-xl bg-red-50 p-4 text-sm text-red-700">
            {error}
          </p>
        )}
        {show && (
          <Panel title="Add tenant">
            <form onSubmit={save} className="space-y-0">
              <section className="border-b p-5">
                <h3 className="text-lg font-semibold">
                  Personal and contact info
                </h3>
                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  <Field name="fullName" label="Full name" required />
                  <Field name="email" label="Email address" type="email" />
                  <SelectField
                    name="gender"
                    label="Gender"
                    options={["male", "female"]}
                  />
                  <SelectField
                    name="tenantStatus"
                    label="Status"
                    options={["pending", "active", "inactive"]}
                    defaultValue="pending"
                  />
                  <Field name="phone" label="Phone" />
                  <Field name="address" label="Address" />
                  <Field
                    name="emergencyContactName"
                    label="Emergency contact"
                  />
                  <Field name="emergencyContactPhone" label="Emergency phone" />
                </div>
              </section>
              <TenantSocialSection />
              <TenantLoginSection createLogin={createLogin} setCreateLogin={setCreateLogin} />
              <TenantInitialLeaseSection rooms={rooms} />
              <TenantDocumentsSection />
              <div className="flex justify-end gap-2 bg-stone-50 p-5">
                <button
                  type="button"
                  onClick={() => setShow(false)}
                  className="rounded-lg border px-4 py-2.5 text-sm"
                >
                  Back to tenants
                </button>
                <button className="rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white">
                  Save tenant
                </button>
              </div>
            </form>
          </Panel>
        )}
        <div className="mb-5 flex flex-wrap gap-0">
          {["active", "pending", "inactive"].map((status) => (
            <button
              key={status}
              onClick={() => status !== statusFilter && changeListSection({ statusFilter: status, page: 0 })}
              className={`border px-4 py-2.5 text-sm capitalize ${statusFilter === status ? "border-blue-700 bg-blue-700 font-semibold text-white" : "border-stone-300 bg-white text-stone-600 hover:bg-stone-50"} first:rounded-l-lg last:rounded-r-lg`}
            >
              {status}{" "}
              <span className="opacity-75">
                ({rows.filter((row) => row.status === status).length})
              </span>
            </button>
          ))}
        </div>
        <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white">
          <div className="flex flex-wrap items-center justify-start gap-3 border-b p-4">
            <label className="order-2 flex items-center gap-2 text-sm text-stone-500">
              Show{" "}
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(0);
                }}
                className="rounded-lg border px-3 py-2"
              >
                <option value="10">10</option>
                <option value="25">25</option>
                <option value="50">50</option>
              </select>
            </label>
            <div className="order-1 flex items-center gap-2 rounded-lg border px-3 py-2">
              <Search size={15} className="text-stone-400" />
              <input
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(0);
                }}
                placeholder="Search tenants…"
                className="w-48 text-sm outline-none"
              />
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] table-fixed text-left text-sm">
              <colgroup>
                {[20, 10, 17, 28, 12, 13].map((width, index) => (
                  <col key={index} style={{ width: `${width}%` }} />
                ))}
              </colgroup>
              <thead className="bg-stone-50 text-xs uppercase tracking-wide text-stone-500">
                <tr>
                  {[
                    "Tenant",
                    "Gender",
                    "Phone",
                    "Room",
                    "Status",
                    "Actions",
                  ].map((label) => (
                    <th
                      key={label}
                      className={
                        label === "Actions"
                          ? "whitespace-nowrap px-3 py-3 text-center font-semibold"
                          : "px-5 py-3 font-semibold"
                      }
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {visibleRows.map((row) => (
                  <tr key={row.id} className="hover:bg-stone-50/70">
                    <td className="px-5 py-4">
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => openTenant(row, "profile")}
                          className="text-left font-semibold text-blue-700 hover:underline"
                        >
                          {row.fullName}
                        </button>
                        {Boolean(row.applicationUnread) && <NewBadge />}
                      </div>
                    </td>
                    <td className="px-5 py-4 capitalize">
                      {row.gender || "—"}
                    </td>
                    <td className="px-5 py-4">{row.phone || "—"}</td>
                    <td className="px-5 py-4 text-blue-700">
                      {row.status === "pending" && row.requestedRoom
                        ? `Requested: ${row.requestedRoom}`
                        : row.room || "—"}
                    </td>
                    <td className="px-5 py-4">
                      <span
                        className={`rounded-full px-2.5 py-1 text-xs capitalize ${row.status === "active" ? "bg-emerald-50 text-emerald-700" : row.status === "pending" ? "bg-amber-50 text-amber-800" : "bg-stone-100 text-stone-600"}`}
                      >
                        {row.status}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-center">
                      <button
                        ref={(element) => {
                          if (element)
                            actionButtons.current.set(row.id, element);
                          else actionButtons.current.delete(row.id);
                        }}
                        data-tenant-action
                        onClick={() => toggleActions(row.id)}
                        aria-expanded={openActions === row.id}
                        className="inline-flex items-center gap-1 rounded-lg border px-3 py-2 text-sm text-stone-600"
                      >
                        <span>Actions</span>
                        <ChevronDown size={14} strokeWidth={1.8} />
                      </button>
                      {openActions === row.id &&
                        menuPosition &&
                        createPortal(
                          <div
                            data-tenant-action
                            style={{
                              position: "fixed",
                              top: menuPosition.top,
                              left: menuPosition.left,
                              zIndex: 1000,
                            }}
                            className="grid min-w-36 rounded-xl border border-stone-200 bg-white py-1 text-sm shadow-xl"
                          >
                            <button
                              onClick={() => openTenant(row, "profile")}
                              className="px-4 py-2.5 text-left hover:bg-stone-50"
                            >
                              View
                            </button>
                            <button
                              onClick={() => openTenant(row, "edit")}
                              className="px-4 py-2.5 text-left hover:bg-stone-50"
                            >
                              Edit
                            </button>
                            {applicationTarget(row) && (
                              <button
                                onClick={() => moveApplication(row, applicationTarget(row))}
                                className="whitespace-nowrap px-4 py-2.5 text-left hover:bg-stone-50"
                              >
                                Move to existing tenant
                              </button>
                            )}
                            {!row.isTenantDeleted && (
                              <button
                                onClick={() => removeTenant(row)}
                                className="px-4 py-2.5 text-left text-red-600 hover:bg-red-50"
                              >
                                Delete
                              </button>
                            )}
                          </div>,
                          document.body,
                        )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {visibleRows.length === 0 && (
              <p className="p-10 text-center text-sm text-stone-500">
                No {statusFilter} tenants found.
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3 text-xs text-stone-500">
            <span>
              Showing {filteredRows.length ? page * pageSize + 1 : 0} to{" "}
              {Math.min((page + 1) * pageSize, filteredRows.length)} of{" "}
              {filteredRows.length} entries
            </span>
            <div className="flex items-center gap-2">
              <button
                disabled={page === 0}
                onClick={() => changeListSection({ page: page - 1 })}
                className="rounded border px-3 py-1.5 disabled:opacity-40"
              >
                Previous
              </button>
              <span>
                {page + 1} / {pageCount}
              </span>
              <button
                disabled={page + 1 >= pageCount}
                onClick={() => changeListSection({ page: page + 1 })}
                className="rounded border px-3 py-1.5 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      </div>
    </AdminFrame>
  );
}

const tenantDocumentUrl = (tenantId, documentId) =>
  `/api/admin/tenants/${encodeURIComponent(tenantId)}/documents/${encodeURIComponent(documentId)}`;
const tenantImageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

function downloadTenantDocument(url, name) {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
}

function TenantDocumentPreview({ tenantId, doc, onClose }) {
  const dialog = useRef(null);
  const [imageUrl, setImageUrl] = useState("");
  const [error, setError] = useState("");
  const name = doc.documentName || doc.fileName || "Uploaded document";
  useEffect(() => {
    const preview = dialog.current;
    preview.showModal();
    const controller = new AbortController();
    let objectUrl;
    apiBlob(tenantDocumentUrl(tenantId, doc.id), { signal: controller.signal })
      .then((blob) => {
        if (controller.signal.aborted) return;
        if (!tenantImageTypes.has(blob.type)) throw new Error("This file cannot be previewed as an image.");
        objectUrl = URL.createObjectURL(blob);
        setImageUrl(objectUrl);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => {
      controller.abort();
      preview.close();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [tenantId, doc.id]);

  function close() {
    dialog.current.close();
    onClose();
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="tenant-document-preview-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      className="m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-4xl rounded-xl bg-white p-0 text-stone-900 shadow-xl backdrop:bg-black/70"
    >
      <header className="flex items-start justify-between gap-3 border-b p-4">
        <h2 id="tenant-document-preview-title" className="break-all text-lg font-semibold">{name}</h2>
        <button type="button" onClick={close} aria-label="Close document preview" className="rounded-lg p-1 text-stone-600 hover:bg-stone-100">
          <X size={20} />
        </button>
      </header>
      <div className="grid min-h-32 place-items-center bg-stone-50 p-4">
        {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : imageUrl ? (
          <img src={imageUrl} alt={name} onError={() => setError("Could not display this image.")} className="max-h-[65dvh] max-w-full rounded-md object-contain" />
        ) : <p role="status" className="text-sm text-stone-600">Loading preview…</p>}
      </div>
      {imageUrl && (
        <footer className="flex justify-end border-t p-4">
          <button type="button" onClick={() => downloadTenantDocument(imageUrl, doc.fileName || name)} className="rounded-lg border px-4 py-2 text-sm font-medium">
            Download
          </button>
        </footer>
      )}
    </dialog>
  );
}

function RemoveTenantDocumentDialog({ tenant, doc, onClose, onRemoved }) {
  const dialog = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const modal = dialog.current;
    modal.showModal();
    return () => modal.close();
  }, []);

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api(tenantDocumentUrl(tenant.id, doc.id), { method: "DELETE" });
      onRemoved(doc.id);
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="remove-document-title" aria-describedby="remove-document-description"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      className="m-auto w-[calc(100%_-_2rem)] max-w-md rounded-xl bg-white p-6 text-stone-900 shadow-xl backdrop:bg-black/55">
      <h2 id="remove-document-title" className="text-lg font-semibold">Remove document?</h2>
      <p id="remove-document-description" className="mt-3 break-words text-sm text-stone-700">
        Remove <strong>{doc.documentName || doc.fileName}</strong> from {tenant.fullName}’s documents? This cannot be undone.
      </p>
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      <div className="mt-6 flex justify-end gap-2">
        <button autoFocus type="button" disabled={busy} onClick={onClose} className="rounded-lg border px-4 py-2 text-sm disabled:opacity-50">Cancel</button>
        <button type="button" disabled={busy} onClick={remove} className="rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
          {busy ? "Removing…" : "Remove document"}
        </button>
      </div>
    </dialog>
  );
}

function TenantProfileView({ tenant, onBack, onEdit, onDocumentRemoved, backLabel = "Back to tenants" }) {
  const photoDialog = useRef(null);
  const [photo, setPhoto] = useState("");
  const [previewDocument, setPreviewDocument] = useAdminOverlay("tenant-document");
  const [removeDocumentId, setRemoveDocumentId] = useAdminOverlay("remove-tenant-document");
  const canRemoveDocument = localStorage.getItem("jolli_role") === "admin";
  const removeDocument = tenant.documents?.find((doc) => doc.id === removeDocumentId);
  const [documentError, setDocumentError] = useAdminSectionMessage(`documents:${tenant.id}`);
  useEffect(() => {
    if (!tenant.profilePhotoUrl) {
      setPhoto("");
      return;
    }
    const controller = new AbortController();
    let objectUrl = "";
    apiBlob(`/api/admin/tenants/${tenant.id}/photo`, {
      signal: controller.signal,
    })
      .then((blob) => {
        if (blob) {
          objectUrl = URL.createObjectURL(blob);
          setPhoto(objectUrl);
        }
      })
      .catch(() => {});
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [tenant.id, tenant.profilePhotoUrl]);
  async function openDocument(doc) {
    setDocumentError("");
    if (tenantImageTypes.has(doc.mimeType)) {
      setPreviewDocument(doc);
      return;
    }
    try {
      const blob = await apiBlob(tenantDocumentUrl(tenant.id, doc.id));
      const url = URL.createObjectURL(blob);
      downloadTenantDocument(url, doc.fileName || doc.documentName);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setDocumentError(error.message);
    }
  }
  const fmtDate = (value) =>
    value
      ? new Date(value).toLocaleDateString("en-PH", {
          year: "numeric",
          month: "short",
          day: "numeric",
        })
      : "Open-ended";
  return (
    <div className="mx-auto max-w-7xl p-5 sm:p-8">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">
            Tenant profile
          </p>
          <h2 className="mt-1 text-2xl font-semibold">{tenant.fullName}</h2>
        </div>
        <div className="flex gap-2">
          <button
            onClick={onBack}
            className="rounded-lg border px-4 py-2.5 text-sm"
          >
            ← {backLabel}
          </button>
          {!tenant.isTenantDeleted && (
            <button
              onClick={onEdit}
              className="rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white"
            >
              Edit tenant
            </button>
          )}
        </div>
      </div>
      <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white">
        <section id="profile-details" className="border-b p-6">
          <h3 className="mb-5 text-lg font-semibold">Profile Details</h3>
          <div className="flex flex-wrap items-center gap-5">
            <div className="grid size-24 shrink-0 place-items-center overflow-hidden rounded-full border bg-sky-50 text-3xl font-semibold text-blue-700">
              {photo ? (
                <button type="button" className="h-full w-full cursor-zoom-in" aria-label={`View profile photo of ${tenant.fullName}`}
                  onClick={() => photoDialog.current.showModal()}>
                  <img src={photo} alt="" className="h-full w-full object-cover" />
                </button>
              ) : (
                tenant.fullName?.[0]?.toUpperCase()
              )}
            </div>
            <dialog ref={photoDialog} aria-label={`Profile photo of ${tenant.fullName}`}
              onClick={event => { if (event.target === event.currentTarget) photoDialog.current.close(); }}
              className="fixed inset-0 m-auto max-w-[94vw] rounded-xl bg-white p-4 backdrop:bg-black/70">
              <div className="mb-3 flex items-center justify-between gap-5">
                <strong>{tenant.fullName}</strong>
                <button type="button" aria-label="Close photo" onClick={() => photoDialog.current.close()}><X /></button>
              </div>
              {photo && <img src={photo} alt={`${tenant.fullName} profile`} className="max-h-[75vh] max-w-full object-contain" />}
            </dialog>
            <div>
              <p className="text-lg font-semibold">{tenant.fullName}</p>
              <p className="mt-1 text-sm text-stone-500">
                {tenant.username && `Username: ${tenant.username} · `}
                {tenant.email || "—"}
              </p>
              <span
                className={`mt-2 inline-flex rounded-full px-2.5 py-1 text-xs capitalize ${tenant.status === "active" ? "bg-emerald-50 text-emerald-700" : tenant.status === "pending" ? "bg-amber-50 text-amber-800" : "bg-stone-100 text-stone-600"}`}
              >
                {tenant.status}
              </span>
            </div>
          </div>
        </section>
        <section id="tenant-details" className="border-b p-6">
          <h3 className="mb-4 text-lg font-semibold">Tenant Details</h3>
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <DetailCard
              title="Personal Details"
              rows={[
                ["Gender", tenant.gender || "—"],
                ["Address", tenant.address || "—"],
                ["Occupied Room", tenant.currentRoom || "—"],
                ...(tenant.requestedRoom ? [["Requested Room", tenant.requestedRoom]] : []),
                ...(tenant.status === "pending" && tenant.requestedRoom ? [
                  ["Requested Start Date", tenant.requestedStartDate ? fmtDate(tenant.requestedStartDate) : "-"],
                  ["Requested End Date", tenant.requestedEndDate ? fmtDate(tenant.requestedEndDate) : "Open-ended"],
                ] : []),
              ]}
            />
            <DetailCard
              title="Contact Details"
              rows={[
                ["Phone", tenant.phone || "—"],
                ["Emergency Contact", tenant.emergencyContactName || "—"],
                ["Emergency Phone", tenant.emergencyContactPhone || "—"],
              ]}
            />
          </div>
        </section>
        <section id="social-accounts" className="border-b p-6">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-lg font-semibold">Social Accounts</h3>
            <span className="rounded-full bg-stone-100 px-2.5 py-1 text-xs">
              {tenant.socialAccounts?.length || 0} linked
            </span>
          </div>
          {tenant.socialAccounts?.length ? (
            <div className="grid gap-3 md:grid-cols-2">
              {tenant.socialAccounts.map((social) => (
                <article key={social.id} className="rounded-xl border p-4">
                  <p className="font-semibold capitalize">{social.platform}</p>
                  {social.accountName && (
                    <p className="mt-1 text-sm text-stone-500">
                      {social.accountName}
                    </p>
                  )}
                  {social.profileUrl && (
                    <a
                      href={social.profileUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-2 block break-all text-sm text-blue-700 underline"
                    >
                      {social.profileUrl}
                    </a>
                  )}
                </article>
              ))}
            </div>
          ) : (
            <p className="text-sm text-stone-500">No social accounts linked.</p>
          )}
        </section>
        <section id="documents" className="border-b p-6">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-lg font-semibold">Uploaded Documents</h3>
            <span className="rounded-full bg-stone-100 px-2.5 py-1 text-xs">
              {tenant.documents?.length || 0} files
            </span>
          </div>
          {documentError && <p role="alert" className="mb-3 text-sm text-red-700">{documentError}</p>}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="border-b bg-stone-50 text-xs uppercase text-stone-500">
                <tr>
                  <th className="px-4 py-3">Document</th>
                  <th className="px-4 py-3">Uploaded</th>
                  <th className="px-4 py-3">File</th>
                  {canRemoveDocument && <th className="px-4 py-3">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y">
                {tenant.documents?.map((doc) => (
                  <tr key={doc.id}>
                    <td className="px-4 py-3">{doc.documentName}</td>
                    <td className="px-4 py-3">{fmtDate(doc.uploadedAt)}</td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => openDocument(doc)}
                        className="text-blue-700 hover:underline"
                        aria-label={`${tenantImageTypes.has(doc.mimeType) ? "Preview" : "Download"} ${doc.documentName}`}
                      >
                        {doc.fileName || doc.documentName}
                      </button>
                    </td>
                    {canRemoveDocument && <td className="px-4 py-3">
                      <button type="button" onClick={() => setRemoveDocumentId(doc.id)}
                        aria-label={`Remove ${doc.documentName || doc.fileName}`} className="text-red-700 hover:underline">
                        Remove
                      </button>
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
            {!tenant.documents?.length && (
              <p className="p-8 text-center text-sm text-stone-500">
                No documents uploaded.
              </p>
            )}
          </div>
        </section>
        <section id="lease-history" className="p-6">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="text-lg font-semibold">Lease History</h3>
              <p className="mt-1 text-sm text-stone-500">
                Every lease recorded for this tenant.
              </p>
            </div>
            <span className="rounded-full bg-stone-100 px-2.5 py-1 text-xs">
              {tenant.leases?.length || 0} leases
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead className="border-b bg-stone-50 text-xs uppercase text-stone-500">
                <tr>
                  <th className="px-4 py-3">Room</th>
                  <th className="px-4 py-3">Lease period</th>
                  <th className="px-4 py-3">Monthly rent</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {tenant.status === "pending" && tenant.requestedRoom && (
                  <tr>
                    <td className="px-4 py-3 text-blue-700">{tenant.requestedRoom}</td>
                    <td className="px-4 py-3">
                      {tenant.requestedStartDate ? fmtDate(tenant.requestedStartDate) : "Start date missing"}
                      {" - "}
                      {tenant.requestedEndDate ? fmtDate(tenant.requestedEndDate) : "Open-ended"}
                    </td>
                    <td className="px-4 py-3">-</td>
                    <td className="px-4 py-3">
                      <span className="rounded-full border border-stone-300 px-2.5 py-1 text-xs text-stone-600">Requested</span>
                    </td>
                  </tr>
                )}
                {tenant.leases?.map((lease) => (
                  <tr key={lease.id}>
                    <td className="px-4 py-3 text-blue-700">
                      {lease.roomName}
                    </td>
                    <td className="px-4 py-3">
                      {fmtDate(lease.startDate)} – {fmtDate(lease.endDate)}
                    </td>
                    <td className="px-4 py-3">{money(lease.monthlyRent)}</td>
                    <td className="px-4 py-3">
                      <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs capitalize text-emerald-700">
                        {lease.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!tenant.leases?.length && !(tenant.status === "pending" && tenant.requestedRoom) && (
              <p className="p-8 text-center text-sm text-stone-500">
                No leases recorded.
              </p>
            )}
          </div>
        </section>
      </div>
      {canRemoveDocument && removeDocument && (
        <RemoveTenantDocumentDialog tenant={tenant} doc={removeDocument}
          onClose={() => setRemoveDocumentId(null)} onRemoved={onDocumentRemoved} />
      )}
      {previewDocument && (
        <TenantDocumentPreview
          key={`${tenant.id}:${previewDocument.id}`}
          tenantId={tenant.id}
          doc={previewDocument}
          onClose={() => setPreviewDocument(null)}
        />
      )}
    </div>
  );
}

function DetailCard({ title, rows }) {
  return (
    <section className="overflow-hidden rounded-xl border">
      <h4 className="border-b px-5 py-4 font-semibold">{title}</h4>
      {rows.map(([label, value]) => (
        <div
          key={label}
          className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4 last:border-b-0"
        >
          <span className="text-stone-500">{label}</span>
          <span className="text-right">{value}</span>
        </div>
      ))}
    </section>
  );
}

function TenantLoginSection({ createLogin, setCreateLogin }) {
  return (
    <section className="border-b p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3 className="font-semibold">Tenant Login Account</h3>
          <p className="mt-1 text-sm text-stone-500">
            Set the sign-in details for the tenant’s account.
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input
            name="createLogin"
            type="checkbox"
            checked={createLogin}
            onChange={(e) => setCreateLogin(e.target.checked)}
            className="size-4 accent-blue-700"
          />
          Create login account
        </label>
      </div>
      {createLogin && (
        <div className="mt-4 grid gap-4 rounded-xl border p-4 md:grid-cols-2">
          <Field
            name="username"
            label="Username"
            required
            minLength={3} maxLength={50}
          />
          <PasswordField
            className="w-full rounded-lg border px-3 py-2 pr-12" maxLength={72}
            name="password"
            label="Password"
            required
            minLength={8}
          />
          <PasswordField
            className="w-full rounded-lg border px-3 py-2 pr-12" maxLength={72}
            name="confirmPassword"
            label="Confirm password"
            required
            minLength={8}
          />
        </div>
      )}
    </section>
  );
}

function TenantEditView({ tenant, onCancel, onSaved, onPhotoRemoved }) {
  const [createLogin, setCreateLogin] = useState(false);
  const [loginCreated, setLoginCreated] = useState(false);
  const canCreateLogin = !Number(tenant.hasLogin) && !loginCreated;
  const pendingApplication = tenant.status === "pending" && Boolean(tenant.requestedRoom);
  const { confirm } = useAdminInteractions();
  const [error, setError] = useAdminSectionMessage(`edit:${tenant.id}`);
  const [notice, setNotice] = useAdminSectionMessage(`edit:${tenant.id}`);
  const [hasProfilePhoto, setHasProfilePhoto] = useState(
    Boolean(tenant.profilePhotoUrl),
  );
  const [selectedPhotoName, setSelectedPhotoName] = useState("");
  const photoInput = useRef(null);
  const [saving, setSaving] = useState(false);
  async function removeProfilePhoto() {
    if (!hasProfilePhoto) return;
    if (!(await confirm({ title: "Remove profile photo?", confirmLabel: "Remove photo", warning: true }))) return;
    setError("");
    setNotice("");
    try {
      await api(`/api/admin/tenants/${tenant.id}/photo`, { method: "DELETE" });
      setHasProfilePhoto(false);
      const input = document.querySelector("[data-profile-photo]");
      if (input) input.value = "";
      setNotice("Profile photo removed.");
      await onPhotoRemoved?.();
    } catch (e) {
      setError(e.message);
    }
  }
  async function submit(event) {
    event.preventDefault();
    setError("");
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form).entries());
    data.createLogin = canCreateLogin && createLogin;
    if (data.createLogin && data.password !== data.confirmPassword) {
      setError("The passwords do not match.");
      return;
    }
    delete data.confirmPassword;
    data.socialAccounts = [...form.querySelectorAll("[data-social-row]")]
      .map((row) => ({
        platform: row.querySelector("[data-platform]").value,
        accountName: row.querySelector("[data-account-name]").value,
        profileUrl: row.querySelector("[data-profile-url]").value,
      }))
      .filter((item) => item.platform);
    const activatingApplication = pendingApplication && data.tenantStatus === "active";
    if (pendingApplication) {
      data.requestedStartDate = data.requestedStartDate || null;
      data.requestedEndDate = data.requestedEndDate || null;
      if (activatingApplication && !data.requestedStartDate) {
        setError("Enter a lease start date before activating this application.");
        return;
      }
      if (data.requestedEndDate && (!data.requestedStartDate || data.requestedEndDate < data.requestedStartDate)) {
        setError("Enter a lease start date and an end date on or after it.");
        return;
      }
    }
    if (!(await confirm({
      title: activatingApplication ? "Activate tenant and create lease?" : "Save tenant changes?",
      confirmLabel: activatingApplication ? "Activate tenant" : "Save changes",
    }))) return;
    setSaving(true);
    try {
      const result = await api(`/api/admin/tenants/${tenant.id}`, {
        method: "PUT",
        body: JSON.stringify(data),
      });
      if (data.createLogin) setLoginCreated(true);
      const photo = form.querySelector("[data-profile-photo]").files[0];
      if (photo) {
        const upload = new FormData();
        upload.append("file", photo);
        await api(`/api/admin/tenants/${tenant.id}/photo`, {
          method: "POST",
          body: upload,
        });
      }
      let docsUploaded = 0;
      for (const row of form.querySelectorAll("[data-document-row]")) {
        const name = row.querySelector("[data-document-name]").value,
          file = row.querySelector("[data-document-file]").files[0];
        if (name && file) {
          const upload = new FormData();
          upload.append("documentName", name);
          upload.append("file", file);
          await api(`/api/admin/tenants/${tenant.id}/documents`, {
            method: "POST",
            body: upload,
          });
          docsUploaded++;
        }
      }
      await onSaved(result, data.createLogin);
      if (docsUploaded) setError("");
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="mx-auto max-w-7xl p-5 sm:p-8">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">
            Tenant management
          </p>
          <h2 className="mt-1 text-2xl font-semibold">Edit Tenant</h2>
        </div>
        <button
          onClick={onCancel}
          className="rounded-lg border px-4 py-2.5 text-sm"
        >
          ← Back to profile
        </button>
      </div>
      {error && (
        <p className="mb-4 rounded-xl bg-red-50 p-4 text-sm text-red-700">
          {error}
        </p>
      )}
      {notice && (
        <p className="mb-4 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-800">
          {notice}
        </p>
      )}
      <form
        onSubmit={submit}
        className="overflow-hidden rounded-2xl border border-stone-200 bg-white"
      >
        <section className="border-b p-5">
          <h3 className="text-lg font-semibold">Personal Info</h3>
          <div className="mt-5 max-w-lg">
            <label className="block text-sm font-medium">
              Profile Photo
              <input
                data-profile-photo
                ref={photoInput}
                type="file"
                accept="image/png,image/jpeg"
                onChange={(event) =>
                  setSelectedPhotoName(event.target.files?.[0]?.name || "")
                }
                className="mt-2 block w-full rounded-lg border bg-white px-3 py-2.5 font-normal"
              />
              <span className="mt-1 block text-xs text-stone-500">
                JPG or PNG, up to 5 MB.
              </span>
            </label>
            {selectedPhotoName && (
              <div className="mt-2 flex items-center justify-between gap-3 rounded-lg bg-stone-50 px-3 py-2 text-xs text-stone-600">
                <span className="min-w-0 truncate">{selectedPhotoName}</span>
                <button
                  type="button"
                  aria-label="Remove selected profile photo"
                  title="Remove selected photo"
                  onClick={() => {
                    if (photoInput.current) photoInput.current.value = "";
                    setSelectedPhotoName("");
                  }}
                  className="grid size-7 shrink-0 place-items-center rounded-full border border-stone-300 text-stone-600 hover:bg-white"
                >
                  <X size={14} />
                </button>
              </div>
            )}
            {hasProfilePhoto && (
              <button
                type="button"
                onClick={removeProfilePhoto}
                className="mt-2 rounded-lg border border-red-200 px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-50"
              >
                Remove current photo
              </button>
            )}
          </div>
          <div className="mt-5 grid gap-4 md:grid-cols-2">
            <Field
              name="fullName"
              label="Full name"
              required
              defaultValue={tenant.fullName}
            />
            <Field
              name="email"
              label="Email address"
              type="email"
              defaultValue={tenant.email || ""}
            />
            <SelectField
              name="gender"
              label="Gender"
              options={["", "male", "female"]}
              defaultValue={tenant.gender || ""}
            />
            <SelectField
              name="tenantStatus"
              label="Status"
              options={tenant.status === "pending" ? ["pending", "active", "inactive"] : ["active", "inactive"]}
              defaultValue={tenant.status}
            />
          </div>
        </section>
        <section className="border-b p-5">
          <h3 className="font-semibold">Contact Info</h3>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <Field
              name="phone"
              label="Phone"
              defaultValue={tenant.phone || ""}
            />
            <Field
              name="address"
              label="Address"
              defaultValue={tenant.address || ""}
            />
            <Field
              name="emergencyContactName"
              label="Emergency contact"
              defaultValue={tenant.emergencyContactName || ""}
            />
            <Field
              name="emergencyContactPhone"
              label="Emergency phone"
              defaultValue={tenant.emergencyContactPhone || ""}
            />
          </div>
        </section>
        {canCreateLogin && <TenantLoginSection createLogin={createLogin} setCreateLogin={setCreateLogin} />}
        {pendingApplication && (
          <section className="border-b p-5">
            <h3 className="font-semibold">Requested Lease</h3>
            <p className="mt-1 text-sm text-stone-600">{tenant.requestedRoom}</p>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <Field name="requestedStartDate" label="Start Date" type="date"
                defaultValue={String(tenant.requestedStartDate || "").slice(0, 10)} />
              <div>
                <Field name="requestedEndDate" label="End Date" type="date"
                  defaultValue={String(tenant.requestedEndDate || "").slice(0, 10)} />
                <p className="mt-1 text-xs text-stone-500">Leave empty for an open-ended lease.</p>
              </div>
            </div>
          </section>
        )}
        <TenantSocialSection initial={tenant.socialAccounts || []} />
        <TenantDocumentsSection />
        <div className="flex justify-end gap-2 bg-stone-50 p-5">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border px-4 py-2.5 text-sm"
          >
            Cancel
          </button>
          <button
            disabled={saving}
            className="rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save tenant"}
          </button>
        </div>
      </form>
    </div>
  );
}

function TenantSocialSection({ initial = [] }) {
  const [items, setItems] = useState(() =>
    initial.length
      ? initial.map((item, index) => ({ ...item, id: item.id || index + 1 }))
      : [{ id: 1 }],
  );
  const add = () =>
    setItems((rows) => [...rows, { id: Date.now() + Math.random() }]);
  return (
    <section className="border-b p-5">
      <h3 className="font-semibold">Social Accounts</h3>
      <p className="mt-1 text-sm text-stone-500">
        Optionally link the tenant’s social profiles.
      </p>
      <div className="mt-4 space-y-3">
        {items.map((item) => (
          <div
            data-social-row
            key={item.id}
            className="grid gap-3 rounded-xl border p-4 md:grid-cols-[1fr_1fr_1.6fr_auto]"
          >
            <label className="text-sm font-medium">
              Social platform
              <select
                data-platform
                defaultValue={item.platform || ""}
                className="mt-1.5 w-full rounded-lg border bg-white px-3 py-2.5"
              >
                <option value="" disabled hidden></option>
                {["Facebook", "X", "Instagram", "Threads"].map((x) => (
                  <option key={x} value={x.toLowerCase()}>
                    {x}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm font-medium">
              Account name
              <input
                data-account-name
                defaultValue={item.accountName || ""}
                className="mt-1.5 w-full rounded-lg border px-3 py-2.5 font-normal"
                placeholder="Optional"
              />
            </label>
            <label className="text-sm font-medium">
              Link
              <input
                data-profile-url
                type="url"
                defaultValue={item.profileUrl || ""}
                className="mt-1.5 w-full rounded-lg border px-3 py-2.5 font-normal"
                placeholder="https://…"
              />
            </label>
            <button
              type="button"
              onClick={() =>
                setItems((rows) =>
                  rows.length === 1
                    ? rows
                    : rows.filter((row) => row.id !== item.id),
                )
              }
              aria-label="Remove social account"
              className="self-end rounded-lg border border-red-200 px-3 py-2.5 text-red-500"
            >
              ×
            </button>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={add}
        className="mt-4 rounded-lg border border-blue-600 px-4 py-2.5 text-sm font-semibold text-blue-700"
      >
        + Add social account
      </button>
    </section>
  );
}

function TenantInitialLeaseSection({ rooms }) {
  const [enabled, setEnabled] = useState(false);
  const [billing, setBilling] = useState(false);
  const [deposit, setDeposit] = useState(false);
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
  return (
    <section className="border-b p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3 className="font-semibold">Initial Lease</h3>
          <p className="mt-1 text-sm text-stone-500">
            Optionally assign a room while creating this tenant.
          </p>
        </div>
        <Toggle
          name="initialLeaseEnabled"
          checked={enabled}
          onChange={setEnabled}
          label="Create lease now"
        />
      </div>
      {enabled && (
        <div className="mt-4 space-y-4 rounded-xl border p-4">
          <InfoBox>
            The room’s monthly rate is divided by capacity automatically. A
            selected security deposit equals one month of rent and is included
            in move-in billing when generated.
          </InfoBox>
          <div className="grid gap-4 md:grid-cols-2">
            <label className="text-sm font-medium">
              Room *
              <select
                name="initialRoomId"
                required
                defaultValue=""
                className="mt-1.5 w-full rounded-lg border bg-white px-3 py-2.5"
              >
                <option value="" disabled hidden></option>
                {rooms
                  .filter((room) => canLeaseRoom(room))
                  .map((room) => (
                    <option key={room.id} value={room.id}>
                      {roomOptionName(room)} · {money(room.monthlyRate)} / month
                      · {roomSlotsOpen(room)} slot
                      {roomSlotsOpen(room) === 1 ? "" : "s"} open
                    </option>
                  ))}
              </select>
            </label>
            <Field
              name="moveInDate"
              label="Move-in date"
              type="date"
              required
              defaultValue={today}
            />
            <label className="text-sm font-medium">
              Lease end date
              <input
                name="leaseEndDate"
                type="date"
                min={today}
                className="mt-1.5 w-full rounded-lg border px-3 py-2.5 font-normal"
              />
              <span className="mt-1 block text-xs text-stone-500">
                Leave empty for an open-ended lease.
              </span>
            </label>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <Toggle
              name="generateBilling"
              checked={billing}
              onChange={setBilling}
              label="Generate billing"
            />
            <Toggle
              name="addSecurityDeposit"
              checked={deposit}
              onChange={setDeposit}
              label="Add security deposit"
            />
          </div>
          <p className="-mt-2 text-xs text-stone-500">
            Billing is off by default. When enabled, one move-in invoice is
            created for first-month rent and any selected deposit.
          </p>
          <label className="block text-sm font-medium">
            Lease notes
            <textarea
              name="leaseNotes"
              rows="3"
              className="mt-1.5 w-full rounded-lg border p-3 font-normal"
            />
          </label>
        </div>
      )}
    </section>
  );
}

function Toggle({ name, checked, onChange, label }) {
  return (
    <label className="flex items-center gap-2 text-sm font-medium">
      <input
        name={name}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="size-4 accent-blue-700"
      />
      {label}
    </label>
  );
}
function InfoBox({ children }) {
  return (
    <div className="rounded-lg border border-blue-100 bg-blue-50 p-4 text-sm leading-6 text-blue-700">
      {children}
    </div>
  );
}

function Field({
  name,
  label,
  type = "text",
  required = false,
  defaultValue = "",
  minLength,
}) {
  const contactNumber = ["phone", "emergencyContactPhone"].includes(name);
  return (
    <label className="block text-sm font-medium text-stone-700">
      {label}
      {required && " *"}
      <input
        name={name}
        type={contactNumber ? "tel" : type}
        required={required}
        minLength={minLength}
        maxLength={contactNumber ? 11 : undefined}
        inputMode={contactNumber ? "numeric" : undefined}
        pattern={contactNumber ? "[0-9]{0,11}" : undefined}
        onInput={
          contactNumber
            ? (event) => {
                event.currentTarget.value = event.currentTarget.value
                  .replace(/\D/g, "")
                  .slice(0, 11);
              }
            : undefined
        }
        defaultValue={defaultValue}
        className="mt-1.5 w-full rounded-lg border border-stone-200 px-3 py-2.5 font-normal outline-none focus:border-blue-600"
      />
    </label>
  );
}
function SelectField({
  name,
  label,
  options,
  required = false,
  defaultValue = "",
}) {
  return (
    <label className="block text-sm font-medium text-stone-700">
      {label}
      <select
        name={name}
        required={required}
        defaultValue={defaultValue}
        className="mt-1.5 w-full rounded-lg border border-stone-200 bg-white px-3 py-2.5 font-normal capitalize outline-none focus:border-blue-600"
      >
        {defaultValue === "" && required && (
          <option value="" disabled hidden></option>
        )}
        {options.map((x) => (
          <option key={x} value={x}>
            {x.replaceAll("_", " ")}
          </option>
        ))}
      </select>
    </label>
  );
}

const ADDITIONAL_ROOM_PHOTO_LIMIT = 12;
const ROOM_PHOTO_TYPES = ".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp";
const roomPhotoSelectionKey = (file) => JSON.stringify([file.name, file.size, file.lastModified]);
const ROOM_IDENTITY_FIELDS = new Set(["roomCode", "roomNumber", "building", "name", "category"]);

function RoomPhotoPicker({ label, multiple = false, onChange, disabled }) {
  return (
    <label className="block text-sm font-medium">
      <span className="block">{label}</span>
      <input type="file" accept={ROOM_PHOTO_TYPES} multiple={multiple} disabled={disabled} onChange={onChange} className="peer sr-only" />
      <span aria-hidden="true" className="mt-1.5 inline-flex cursor-pointer rounded-lg border bg-white px-3 py-2 peer-focus-visible:outline-2 peer-focus-visible:outline-blue-700 peer-disabled:cursor-not-allowed peer-disabled:opacity-50">
        {multiple ? "Choose images" : "Choose image"}
      </span>
    </label>
  );
}

function SelectedRoomPhotos({ files, onRemove, disabled }) {
  if (!files.length) return null;
  return (
    <ul className="space-y-1">
      {files.map((file) => (
        <li
          key={roomPhotoSelectionKey(file)}
          className="flex items-center justify-between gap-3 rounded-lg bg-stone-50 py-1 pl-3 pr-1 text-sm text-stone-700"
        >
          <span className="min-w-0 truncate" title={file.name}>{file.name}</span>
          <button
            type="button"
            aria-label={`Remove ${file.name}`}
            onClick={() => onRemove(file)}
            disabled={disabled}
            className="grid size-8 shrink-0 place-items-center rounded-md text-stone-600 enabled:hover:bg-red-50 enabled:hover:text-red-700 disabled:opacity-50"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function RoomPhotoImage({ photoId, alt, className, onClick }) {
  const [photo, setPhoto] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    let url;
    apiBlob(`/api/admin/room-images/${photoId}`, { signal: controller.signal })
      .then((blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setPhoto({ id: photoId, url });
      })
      .catch(() => {});
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [photoId]);
  if (photo?.id !== photoId) return <div className={className} aria-hidden="true" />;
  return <img src={photo.url} alt={alt} className={className} onClick={onClick} />;
}

function RoomPage() {
  const { confirm } = useAdminInteractions();
  const location = useLocation();
  const [navigate, goBack] = useAdminNavigation();
  const roomReturnParams = new URLSearchParams(location.search);
  const returnToLease =
    roomReturnParams.get("from") === "lease" &&
    Boolean(roomReturnParams.get("leaseId"));
  const returnToLeases = roomReturnParams.get("from") === "leases";
  const returnLeaseId = roomReturnParams.get("leaseId");
  const blankRoom = {
    roomCode: "",
    roomNumber: "",
    building: "",
    category: "",
    floor: "",
    capacity: 1,
    monthlyRate: 0,
    status: "available",
    isPublished: false,
    publicSummary: "",
    description: "",
    roomsLeftOverride: "",
    sortOrder: 0,
    primaryImage: "",
    showInGallery: false,
    galleryTitle: "",
    galleryDescription: "",
    additionalImages: null,
  };
  const [{ filter, page, pageSize, query }, setList, changeListSection] = useAdminListHistory("rooms", {
    filter: "available",
    page: 0,
    pageSize: 10,
    query: "",
  });
  const setPage = (value) => setList("page", value);
  const setPageSize = (value) => setList("pageSize", value);
  const setQuery = (value) => setList("query", value);
  const [tenantRoom, setTenantRoom] = useAdminOverlay("room-tenants");
  const [openRoomAction, setOpenRoomAction] = useState(null);
  useEffect(() => setOpenRoomAction(null), [location.key]);
  const [previewPhoto, setPreviewPhoto] = useAdminOverlay("room-photo");
  const [removingOccupant, setRemovingOccupant] = useState(null);
  const activeSave = useRef(null);
  const roomCodeInput = useRef(null);
  const roomNumberInput = useRef(null);
  const [rows, setRows] = useState([]),
    [view, setView] = useState("list"),
    [room, setRoom] = useState(null),
    [form, setForm] = useState(blankRoom),
    [busy, setBusy] = useState(false),
    [primaryFile, setPrimaryFile] = useState(null),
    [additionalFiles, setAdditionalFiles] = useState([]),
    [photoLimitReached, setPhotoLimitReached] = useState(false),
    [savedPhotos, setSavedPhotos] = useState([]),
    [activePhotoIndex, setActivePhotoIndex] = useState(0);
  const [error, setError] = useAdminSectionMessage(filter);
  const [roomIdentityError, setRoomIdentityError] = useAdminSectionMessage(filter);
  const duplicateRoomNumber = roomIdentityError.startsWith("Room No. ");
  async function load() {
    try {
      setRows(await api("/api/admin/rooms"));
    } catch (e) {
      setError(e.message);
    }
  }
  useEffect(() => {
    load();
  }, []);
  useEffect(() => () => { activeSave.current = null; }, [location.search]);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const roomId = params.get("room");
    const requestedView = params.get("view");
    setPrimaryFile(null);
    setAdditionalFiles([]);
    setPhotoLimitReached(false);
    setBusy(false);
    setActivePhotoIndex(0);
    if (!roomId && params.get("create") === "1") {
      setRoom(null);
      setForm(blankRoom);
      setSavedPhotos([]);
      setView("form");
      return;
    }
    if (!roomId || !["details", "edit"].includes(requestedView)) {
      setRoom(null);
      setView("list");
      return;
    }
    let active = true;
    api(`/api/admin/rooms/${roomId}`)
      .then((details) => {
        if (!active) return;
        setRoom(details);
        setSavedPhotos(details.photos || []);
        setForm({
          ...blankRoom,
          ...details,
          roomsLeftOverride: details.roomsLeftOverride ?? "",
          additionalImages: null,
        });
        setView(requestedView === "edit" ? "form" : "details");
      })
      .catch((err) => {
        if (!active) return;
        setView("list");
        setError(err.message);
      });
    return () => {
      active = false;
    };
  }, [location.search]);

  function selectPrimaryPhoto(event) {
    const input = event.currentTarget;
    if (input.files?.length) setPrimaryFile(input.files[0]);
    input.value = "";
  }

  function setLandingPagePhotos(enabled) {
    val("showInGallery", enabled);
    if (!enabled) {
      setPrimaryFile(null);
      setAdditionalFiles([]);
      setPhotoLimitReached(false);
    }
  }

  function selectAdditionalPhotos(event) {
    const input = event.currentTarget;
    const selected = Array.from(input.files || []);
    input.value = "";
    if (!selected.length) return;
    const combined = new Map([...additionalFiles, ...selected].map(
      (file) => [roomPhotoSelectionKey(file), file],
    ));
    setPhotoLimitReached(combined.size > ADDITIONAL_ROOM_PHOTO_LIMIT);
    setAdditionalFiles(Array.from(combined.values()).slice(0, ADDITIONAL_ROOM_PHOTO_LIMIT));
  }

  function removeSelectedPhoto(file) {
    setPhotoLimitReached(false);
    setAdditionalFiles((files) => files.filter((item) => item !== file));
  }
  function openForm(item = null) {
    setError("");
    navigate(
      item?.id
        ? `/admin/rooms?room=${encodeURIComponent(item.id)}&view=edit`
        : "/admin/rooms?create=1",
    );
  }
  function openDetails(item) {
    setError("");
    navigate(`/admin/rooms?room=${encodeURIComponent(item.id)}&view=details`);
  }
  function val(name, value) {
    setForm((old) => ({ ...old, [name]: value }));
    if (roomIdentityError && ROOM_IDENTITY_FIELDS.has(name)) setRoomIdentityError("");
  }
  async function removePhoto(photo) {
    if (!(await confirm({
      title: `Delete ${photo.isPrimary ? "primary" : "additional"} room image?`,
      message: "This cannot be undone.",
      confirmLabel: "Delete image",
      warning: true,
    }))) return;
    try {
      await api(`/api/admin/rooms/${room.id}/photos/${photo.id}`, {
        method: "DELETE",
      });
      setSavedPhotos((old) => old.filter((item) => item.id !== photo.id));
      setRoom((old) =>
        old
          ? {
              ...old,
              photos: old.photos?.filter((item) => item.id !== photo.id),
              primaryImageId:
                old.primaryImageId === photo.id ? null : old.primaryImageId,
              primaryImage:
                old.primaryImageId === photo.id ? null : old.primaryImage,
            }
          : old,
      );
      if (form.primaryImageId === photo.id)
        setForm((old) => ({
          ...old,
          primaryImageId: null,
          primaryImage: null,
        }));
    } catch (err) {
      setError(err.message);
    }
  }
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    if (form.showInGallery && !primaryFile && !savedPhotos.some((photo) => photo.isPrimary)) {
      setError("Choose a primary image to display room photos on the landing page.");
      return;
    }
    const rateChanged = room && Number(room.monthlyRate) !== Number(form.monthlyRate);
    if (!(await confirm({
      title: room ? "Save room changes?" : "Create room?",
      message: rateChanged
        ? `Active leases will use ${precisePesoFormat.format(roomRentPerTenant(form))} per tenant per month. Outstanding rent and existing security deposits will be recalculated.`
        : undefined,
      confirmLabel: room ? "Save changes" : "Create room",
      warning: Boolean(rateChanged),
    }))) return;
    const attempt = {};
    activeSave.current = attempt;
    setBusy(true);
    setError("");
    setRoomIdentityError("");
    let savedRoomId;
    try {
      const payload = {
        ...form,
        capacity: Number(form.capacity),
        monthlyRate: Number(form.monthlyRate),
        roomsLeftOverride:
          form.roomsLeftOverride === "" ? null : Number(form.roomsLeftOverride),
        sortOrder: Number(form.sortOrder || 0),
      };
      const saved = await api(
        room ? `/api/admin/rooms/${room.id}` : "/api/admin/rooms",
        { method: room ? "PUT" : "POST", body: JSON.stringify(payload) },
      );
      savedRoomId = room?.id || saved.roomId;
      for (const file of [
        ...(form.showInGallery && primaryFile ? [{ file: primaryFile, primary: true }] : []),
        ...(form.showInGallery && (primaryFile || savedPhotos.some((photo) => photo.isPrimary))
          ? additionalFiles.map((file) => ({ file, primary: false })) : []),
      ]) {
        const body = new FormData();
        body.append("file", file.file);
        const params = new URLSearchParams({ primary: file.primary });
        if (file.primary) params.set("showInGallery", Boolean(form.showInGallery));
        const uploaded = await api(`/api/admin/rooms/${savedRoomId}/photos?${params}`, {
          method: "POST",
          body,
        });
        if (activeSave.current !== attempt) continue;
        if (file.primary) {
          setPrimaryFile(null);
          setForm((current) => ({ ...current, primaryImage: uploaded.imageUrl ?? current.primaryImage }));
        } else {
          removeSelectedPhoto(file.file);
        }
      }
      await load();
      goBack("/admin/rooms");
    } catch (err) {
      if (activeSave.current !== attempt) return;
      if (!savedRoomId && err.status === 409) {
        setRoomIdentityError(err.message);
        const field = err.message.startsWith("Room No. ") ? roomNumberInput : roomCodeInput;
        field.current?.focus();
        return;
      }
      setError(err.message);
      if (savedRoomId) {
        setRoom((current) => ({ ...current, id: savedRoomId, monthlyRate: Number(form.monthlyRate) }));
        const details = await api(`/api/admin/rooms/${savedRoomId}`).catch(() => null);
        if (details && activeSave.current === attempt) {
          setRoom(details);
          setSavedPhotos(details.photos || []);
        }
      }
    } finally {
      if (activeSave.current === attempt) setBusy(false);
    }
  }
  async function remove(item) {
    if (!(await confirm({ title: `Delete room ${item.roomCode}?`, confirmLabel: "Delete room", warning: true }))) return;
    try {
      await api(`/api/admin/rooms/${item.id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      setError(e.message);
    }
  }
  async function removeOccupant(person) {
    if (removingOccupant !== null) return;
    setError("");
    if (person.hasPartiallyPaidBilling) {
      setError(`${person.tenantName} has a partially paid billing. Resolve it before removing the occupant.`);
      return;
    }
    if (!(await confirm({
      title: `Remove ${person.tenantName} from this room?`,
      message: "The tenant will move to Inactive. The active lease will be archived and its unpaid bills moved to Deleted Billings. Paid bills and payment records will be kept.",
      confirmLabel: "Remove occupant",
      warning: true,
      delayMs: 5000,
    }))) return;
    setRemovingOccupant(person.tenantId);
    try {
      await api(`/api/admin/rooms/${room.id}/occupants/${person.tenantId}`, { method: "DELETE" });
      const details = await api(`/api/admin/rooms/${room.id}`);
      setRoom(details);
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setRemovingOccupant(null);
    }
  }
  const filtered = rows.filter(
      (r) =>
        (filter === "all" || roomMatchesTab(r, filter)) &&
        JSON.stringify(r).toLowerCase().includes(query.toLowerCase()),
    ),
    pages = Math.max(1, Math.ceil(filtered.length / pageSize)),
    shown = filtered.slice(page * pageSize, (page + 1) * pageSize);
  const input = (key, label, type = "text", required = false, extra = {}) => (
    <label className="block text-sm font-medium text-stone-700">
      {label}
      {required && " *"}
      <input
        type={type}
        required={required}
        value={form[key] ?? ""}
        onChange={(e) => val(key, e.target.value)}
        {...extra}
        className="mt-1.5 w-full rounded-lg border border-stone-200 px-3 py-2.5 font-normal outline-none focus:border-blue-500"
      />
    </label>
  );
  const select = (key, label, options) => (
    <label className="block text-sm font-medium text-stone-700">
      {label}
      <select
        value={form[key]}
        onChange={(e) => val(key, e.target.value)}
        className="mt-1.5 w-full rounded-lg border border-stone-200 bg-white px-3 py-2.5 font-normal capitalize"
      >
        {options.map((x) => (
          <option key={x} value={x}>
            {x}
          </option>
        ))}
      </select>
    </label>
  );
  const toggle = (key, label) => (
    <label className="flex items-center gap-2 text-sm font-medium">
      <input
        type="checkbox"
        checked={Boolean(form[key])}
        onChange={(e) => val(key, e.target.checked)}
        className="size-4 accent-blue-700"
      />
      {label}
    </label>
  );
  const footer = (
    <footer className="flex justify-end gap-3 border-t bg-stone-50 p-5">
      <button
        type="button"
        onClick={() => {
          goBack("/admin/rooms");
        }}
        className="rounded-lg border border-stone-300 px-4 py-2.5 text-sm"
      >
        Cancel
      </button>
      <button
        disabled={busy}
        className="rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
      >
        {busy ? "Saving…" : "▣ Save Room"}
      </button>
    </footer>
  );
  const galleryPhotos = room?.photos || [],
    activePhoto = galleryPhotos[activePhotoIndex] || null;
  function changePhoto(step) {
    if (!galleryPhotos.length) return;
    setActivePhotoIndex(
      (index) => (index + step + galleryPhotos.length) % galleryPhotos.length,
    );
  }
  useEffect(() => {
    if (!previewPhoto) return;
    const onKey = (e) => {
      if (e.key === "Escape") setPreviewPhoto(null);
      if (e.key === "ArrowLeft") changePhoto(-1);
      if (e.key === "ArrowRight") changePhoto(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewPhoto, galleryPhotos.length]);
  const roomTabs = ["available", "occupied", "reserved", "maintenance"].map(status => ({
    status,
    label: `${status[0].toUpperCase()}${status.slice(1)} rooms`,
    count: rows.filter(room => roomMatchesTab(room, status)).length,
  }));
  const activeRoomTab = roomTabs.find(tab => tab.status === filter) ?? roomTabs[0];
  return (
    <AdminFrame title="Rooms">
      <div className="mx-auto max-w-7xl p-5 sm:p-8">
        {error && (
          <p className="mb-4 rounded-xl bg-red-50 p-4 text-sm text-red-700">
            {error}
          </p>
        )}
        {view === "list" ? (
          <>
            <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
              <h2 className="text-2xl font-semibold">Rooms</h2>
              <button
                onClick={() => openForm()}
                className="rounded-lg bg-blue-700 px-4 py-3 text-sm font-semibold text-white"
              >
                <Plus size={16} className="mr-2 inline" />
                Add Room
              </button>
            </div>
            <div className="overflow-hidden rounded-xl border border-stone-200 bg-white">
              <div className="border-b p-3 md:hidden">
                <p id="room-status-label" className="text-sm font-medium text-stone-700">Room status</p>
                <details
                  className="group mt-1 rounded-lg border border-stone-300 bg-white text-sm"
                  onBlur={event => {
                    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
                  }}
                  onKeyDown={event => {
                    if (event.key === "Escape" && event.currentTarget.open) {
                      event.stopPropagation();
                      event.currentTarget.open = false;
                      event.currentTarget.querySelector("summary").focus();
                    }
                  }}
                >
                  <summary
                    aria-labelledby="room-status-label room-status-selection"
                    className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-3 py-2.5 [&::-webkit-details-marker]:hidden"
                  >
                    <span id="room-status-selection">{activeRoomTab.label} ({activeRoomTab.count})</span>
                    <ChevronDown size={16} aria-hidden="true" className="shrink-0 group-open:rotate-180" />
                  </summary>
                  <ul className="space-y-1 border-t border-stone-200 p-1">
                    {roomTabs.map(({ status, label, count }) => (
                      <li key={status}>
                        <button
                          type="button"
                          aria-pressed={filter === status}
                          onClick={event => {
                            const dropdown = event.currentTarget.closest("details");
                            dropdown.open = false;
                            dropdown.querySelector("summary").focus();
                            if (status !== filter) changeListSection({ filter: status, page: 0 });
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-2.5 text-left ${filter === status ? "bg-blue-50 font-semibold text-blue-700" : "text-stone-700 hover:bg-stone-50"}`}
                        >
                          {label}
                          <span className="shrink-0 tabular-nums">{count}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </details>
              </div>
              <div className="hidden flex-wrap gap-1 border-b px-3 pt-3 md:flex">
                {roomTabs.map(({ status, label, count }) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => status !== filter && changeListSection({ filter: status, page: 0 })}
                    className={`rounded-t-lg px-4 py-3 text-sm ${filter === status ? "border border-b-white bg-white font-medium text-blue-700" : "border border-transparent text-stone-500 hover:text-stone-700"}`}
                  >
                    {label}{" "}
                    <span
                      className={`rounded px-2 py-1 text-xs ${filter === status ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-600"}`}
                    >
                      {count}
                    </span>
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-start gap-3 p-3">
                <label className="order-2 flex items-center gap-2 text-sm text-stone-500">
                  Show{" "}
                  <select
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setPage(0);
                    }}
                    className="rounded border px-2 py-1.5"
                  >
                    <option value="10">10</option>
                    <option value="25">25</option>
                    <option value="50">50</option>
                  </select>
                </label>
                <div className="order-1 rounded border px-3 py-2">
                  <Search size={15} className="mr-2 inline text-stone-400" />
                  <input
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setPage(0);
                    }}
                    placeholder="Search rooms…"
                    className="text-sm outline-none"
                  />
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[1000px] table-fixed text-left text-sm">
                  <colgroup>
                    {[24, 10, 16, 11, 21, 18].map((width, index) => (
                      <col key={index} style={{ width: `${width}%` }} />
                    ))}
                  </colgroup>
                  <thead className="border-b bg-stone-50 text-xs uppercase text-stone-500">
                    <tr>
                      {[
                        "Room",
                        "Capacity",
                        "Rate",
                        "Status",
                        "Tenant",
                        "Actions",
                      ].map((x) => (
                        <th key={x} className={`px-4 py-3 ${x === "Tenant" ? "text-center" : x === "Actions" ? "text-right" : ""}`}>
                          {x === "Actions" ? <span className="inline-block w-[112px] text-center">{x}</span> : x}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {shown.map((item) => (
                      <tr key={item.id} className="hover:bg-stone-50">
                        <td className="px-4 py-4">
                          <button
                            onClick={() => openDetails(item)}
                            className="text-left font-medium text-blue-700 hover:underline"
                          >
                            {roomOptionName(item)}
                          </button>
                        </td>
                        <td className="px-4 py-4">
                          {item.occupants || 0}/{item.capacity || 0}
                        </td>
                        <td className="px-4 py-4">
                          <div>
                            {money(item.monthlyRate)}{" "}
                            <span className="text-stone-500">room / month</span>
                          </div>
                          <div className="text-xs text-stone-500">
                            {money(
                              Number(item.monthlyRate || 0) /
                                Math.max(1, item.capacity || 1),
                            )}{" "}
                            per tenant
                          </div>
                        </td>
                        <td className="px-4 py-4">
                          <RoomAvailabilityBadge room={item} pendingReservation={filter === "reserved" && Number(item.pendingApplications) > 0} />
                        </td>
                        <td className="px-4 py-4 text-center">
                          {filter === "reserved" && item.pendingApplicants?.length > 0 ? (
                            <div className="flex flex-col items-center gap-1">
                              {item.pendingApplicants.map((applicant) => (
                                <button key={applicant.id} type="button"
                                  onClick={() => navigate(`/admin/tenants?tenant=${encodeURIComponent(applicant.id)}&view=profile&from=room&roomId=${encodeURIComponent(item.id)}`)}
                                  className="text-blue-700 hover:underline">
                                  {applicant.name}
                                </button>
                              ))}
                            </div>
                          ) : item.occupants > 1 ? (
                            <button
                              type="button"
                              onClick={() => setTenantRoom(item)}
                              className="rounded-lg border px-3 py-2 text-sm transition-colors hover:border-blue-600 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 active:border-blue-700 active:bg-blue-200 active:text-blue-800"
                              aria-label={`View ${item.occupants} tenants in ${roomOptionName(item)}`}
                            >
                              View tenants ({item.occupants})
                            </button>
                          ) : item.tenantName || "–"}
                        </td>
                        <td className="px-4 py-4 text-right">
                          <RoomActions
                            open={openRoomAction === item.id}
                            onOpen={() => setOpenRoomAction(item.id)}
                            onClose={() => setOpenRoomAction(null)}
                            onView={() => openDetails(item)}
                            onEdit={() => openForm(item)}
                            onDelete={() => remove(item)}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {shown.length === 0 && (
                  <p className="p-8 text-center text-sm text-stone-500">
                    No rooms found.
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-sm text-stone-500">
                <span>
                  Showing {filtered.length ? page * pageSize + 1 : 0} to{" "}
                  {Math.min((page + 1) * pageSize, filtered.length)} of{" "}
                  {filtered.length} entries
                </span>
                <div className="flex items-center gap-2">
                  <button
                    disabled={!page}
                    onClick={() => changeListSection({ page: 0 })}
                    className="px-2 disabled:opacity-30"
                  >
                    «
                  </button>
                  <button
                    disabled={!page}
                    onClick={() => changeListSection({ page: page - 1 })}
                    className="px-2 disabled:opacity-30"
                  >
                    ‹
                  </button>
                  <span className="rounded bg-blue-700 px-3 py-1.5 text-white">
                    {page + 1}
                  </span>
                  <button
                    disabled={page + 1 >= pages}
                    onClick={() => changeListSection({ page: page + 1 })}
                    className="px-2 disabled:opacity-30"
                  >
                    ›
                  </button>
                  <button
                    disabled={page + 1 >= pages}
                    onClick={() => changeListSection({ page: pages - 1 })}
                    className="px-2 disabled:opacity-30"
                  >
                    »
                  </button>
                </div>
              </div>
            </div>
          </>
        ) : null}
        {view === "form" && (
          <>
            <div className="mb-5 flex items-center justify-between">
              <div>
                <p className="text-xs uppercase text-stone-500">
                  Room management
                </p>
                <h2 className="mt-1 text-2xl font-semibold">
                  {room ? "Edit Room" : "Add Room"}
                </h2>
              </div>
              <button
                onClick={() => {
                  goBack("/admin/rooms");
                }}
                className="rounded-lg border px-4 py-2.5 text-sm"
              >
                ← Back to rooms
              </button>
            </div>
            <form
              onSubmit={save}
              className="overflow-hidden rounded-xl border border-stone-200 bg-white"
            >
              <div>
                <div>
                  <section
                    id="room-section-0"
                    className="space-y-5 border-b p-5 sm:p-6"
                  >
                    <h3 className="text-xl font-semibold">Room Details</h3>
                    {roomIdentityError && (
                      <p id="room-identity-error" role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
                        {roomIdentityError}
                      </p>
                    )}
                    <div className="grid gap-4 md:grid-cols-3">
                      {input("roomCode", "Code", "text", true, {
                        name: "roomCode",
                        ref: roomCodeInput,
                        "aria-describedby": roomIdentityError && !duplicateRoomNumber ? "room-identity-error" : undefined,
                      })}
                      {input("roomNumber", "No.", "text", true, {
                        name: "roomNumber",
                        ref: roomNumberInput,
                        "aria-invalid": duplicateRoomNumber || undefined,
                        "aria-describedby": duplicateRoomNumber ? "room-identity-error" : undefined,
                      })}
                      {input("building", "Building")}
                      {input("category", "Category")}
                      {input("capacity", "Capacity", "number", true, {
                        min: 1,
                      })}
                      <div className="text-sm font-medium">Total Room Rate / Month *
                        <div className="mt-1.5 flex overflow-hidden rounded-lg border border-stone-200 bg-white">
                          <span className="grid w-10 shrink-0 place-items-center border-r text-stone-500">₱</span>
                          <input type="number" min="0" step="0.01" required value={form.monthlyRate ?? ""}
                            onChange={e => val("monthlyRate", e.target.value)} className="w-full px-3 py-2.5 font-normal outline-none" />
                        </div>
                      </div>
                      {select("status", "Status", room ? ["available", "reserved", "occupied", "maintenance"] : ["available", "reserved", "maintenance"])}
                      <label className="block text-sm font-medium md:col-span-3">
                        Description
                        <textarea
                          value={form.description || ""}
                          onChange={(e) => val("description", e.target.value)}
                          rows="4"
                          className="mt-1.5 w-full rounded-lg border p-3 font-normal"
                        />
                      </label>
                    </div>
                  </section>
                  <section id="room-section-1" className="space-y-3 border-b p-5 sm:p-6">
                    <h3 className="font-semibold">Public Listing</h3>
                    {toggle("isPublished", "Show on the landing page when available")}
                  </section>
                  <section id="room-section-2" className="space-y-5 p-5 sm:p-6">
                    <div>
                      <h3 className="font-semibold">Room Images</h3>
                      <p className="mt-1 text-sm text-stone-500">
                        Set a primary image and add up to 12 additional room
                        views.
                      </p>
                    </div>
                    {savedPhotos.length > 0 && (
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                        {savedPhotos.map((photo) => (
                          <div
                            key={photo.id}
                            className="relative overflow-hidden rounded-lg border"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                const index = galleryPhotos.findIndex(
                                  (item) => item.id === photo.id,
                                );
                                if (index >= 0) setActivePhotoIndex(index);
                                setPreviewPhoto(photo.id);
                              }}
                              aria-label="Preview room image"
                              className="block w-full cursor-zoom-in"
                            >
                              <RoomPhotoImage
                                photoId={photo.id}
                                alt={
                                  photo.isPrimary ? "Primary room" : "Room view"
                                }
                                className="h-36 w-full object-cover"
                              />
                            </button>
                            <span className="absolute bottom-2 left-2 rounded bg-white/90 px-2 py-1 text-xs">
                              {photo.isPrimary ? "Primary image" : "Room image"}
                            </span>
                            <button
                              type="button"
                              aria-label="Delete room image"
                              onClick={() => removePhoto(photo)}
                              disabled={busy}
                              className="absolute right-2 top-2 grid size-8 place-items-center rounded-full bg-white text-lg font-semibold text-red-600 shadow enabled:hover:bg-red-50 disabled:opacity-50"
                            >
                              ×
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    <Toggle name="showInGallery" checked={Boolean(form.showInGallery)} onChange={setLandingPagePhotos}
                      label="Display room photos on the landing page" />
                    {form.showInGallery && (
                      <>
                        <RoomPhotoPicker label="Upload Primary Image" onChange={selectPrimaryPhoto} disabled={busy} />
                        <SelectedRoomPhotos files={primaryFile ? [primaryFile] : []}
                          onRemove={() => { setPrimaryFile(null); setAdditionalFiles([]); setPhotoLimitReached(false); }} disabled={busy} />
                        {(primaryFile || savedPhotos.some((photo) => photo.isPrimary)) && (
                          <>
                            <RoomPhotoPicker label="Additional Images" multiple onChange={selectAdditionalPhotos} disabled={busy} />
                            <p className="text-xs text-stone-500">
                              Select up to {ADDITIONAL_ROOM_PHOTO_LIMIT} additional images per save. Use Ctrl or Shift to select multiple files.
                            </p>
                            {photoLimitReached && (
                              <p role="status" className="text-sm text-amber-800">
                                Only the first {ADDITIONAL_ROOM_PHOTO_LIMIT} additional images were kept.
                              </p>
                            )}
                            <SelectedRoomPhotos files={additionalFiles} onRemove={removeSelectedPhoto} disabled={busy} />
                          </>
                        )}
                      </>
                    )}
                  </section>
                </div>
              </div>
              {footer}
            </form>
          </>
        )}
        {view === "details" && room && (
          <>
            <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs uppercase tracking-wide text-stone-500">
                  Room details
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-3">
                  <h2 className="text-2xl font-semibold">
                    {room.name ||
                      `${room.building || ""} ${room.category || ""} - Room ${room.roomCode}`}
                  </h2>
                  <RoomAvailabilityBadge room={room} />
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => {
                    if (returnToLease) {
                      goBack(
                        `/admin/leases?lease=${encodeURIComponent(returnLeaseId)}&view=detail`,
                      );
                    } else if (returnToLeases) {
                      goBack("/admin/leases");
                    } else {
                      goBack("/admin/rooms");
                    }
                  }}
                  className="rounded-lg border px-4 py-2.5"
                >
                  ← {returnToLease ? "Back to lease" : returnToLeases ? "Back to leases" : "Back to rooms"}
                </button>
                <button
                  onClick={() => openForm(room)}
                  className="rounded-lg bg-blue-700 px-4 py-2.5 font-semibold text-white"
                >
                  Edit room
                </button>
              </div>
            </div>
            <div className="grid gap-5 lg:grid-cols-[1.2fr_.88fr]">
              <section className="overflow-hidden rounded-xl border border-stone-200 bg-white">
                <div className="group relative h-72 bg-stone-100 sm:h-[380px]">
                  {activePhoto ? (
                    <button
                      type="button"
                      onClick={() => setPreviewPhoto(activePhoto.id)}
                      className="block h-full w-full cursor-zoom-in"
                      aria-label="Preview room image"
                    >
                      <RoomPhotoImage
                        photoId={activePhoto.id}
                        alt={room.name || room.roomCode}
                        className="h-full w-full object-cover"
                      />
                    </button>
                  ) : (
                    <div className="grid h-full place-items-center text-sm text-stone-400">
                      No room images uploaded
                    </div>
                  )}
                  {galleryPhotos.length > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={() => changePhoto(-1)}
                        aria-label="Previous room image"
                        className="absolute left-3 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-2xl text-stone-800 shadow transition hover:bg-white"
                      >
                        <ChevronLeft size={22} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => changePhoto(1)}
                        aria-label="Next room image"
                        className="absolute right-3 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-2xl text-stone-800 shadow transition hover:bg-white"
                      >
                        <ChevronRight size={22} aria-hidden="true" />
                      </button>
                      <span className="absolute bottom-3 right-3 rounded-full bg-black/60 px-2.5 py-1 text-xs text-white">
                        {activePhotoIndex + 1} / {galleryPhotos.length}
                      </span>
                    </>
                  )}
                </div>
                <div className="flex items-center justify-between gap-4 p-5">
                  <div>
                    <h3 className="font-semibold">
                      {room.category || room.floor || "Room"}
                    </h3>
                    <p className="mt-1 text-sm text-stone-500">
                      {[room.building, room.roomCode && `Room ${room.roomCode}`]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  <button
                    onClick={() => openForm(room)}
                    className="shrink-0 rounded-lg border px-4 py-2.5 text-sm text-stone-600"
                  >
                    ▧ Manage Photos
                  </button>
                </div>
              </section>
              <section className="rounded-xl border border-stone-200 bg-white">
                <header className="border-b px-5 py-5">
                  <h3 className="font-semibold">At a Glance</h3>
                </header>
                <div className="grid grid-cols-2 gap-4 p-5">
                  <div className="rounded-lg border p-4">
                    <p className="text-sm text-stone-500">
                      Total room rate / month
                    </p>
                    <b className="mt-2 block text-xl">
                      {money(room.monthlyRate)}
                    </b>
                    <p className="mt-1 text-xs text-stone-500">
                      {money(
                        Number(room.monthlyRate || 0) /
                          Math.max(1, room.capacity || 1),
                      )}{" "}
                      per tenant
                    </p>
                  </div>
                  <div className="rounded-lg border p-4">
                    <p className="text-sm text-stone-500">Availability</p>
                    <b className="mt-2 block text-xl">
                      {room.roomsLeftOverride ??
                        Math.max(
                          0,
                          (room.capacity || 0) - (room.occupants || 0),
                        )}
                      <span className="ml-1 text-sm font-normal text-stone-500">
                        / {room.capacity}
                      </span>
                    </b>
                    <p className="mt-1 text-xs text-stone-500">
                      slot
                      {Math.max(
                        0,
                        (room.capacity || 0) - (room.occupants || 0),
                      ) === 1
                        ? ""
                        : "s"}{" "}
                      open
                    </p>
                  </div>
                  <div className="rounded-lg border p-4">
                    <p className="text-sm text-stone-500">Occupants</p>
                    <b className="mt-2 block text-xl">{room.occupants || 0}</b>
                    <p className="mt-1 text-xs text-stone-500">
                      active lease{room.occupants === 1 ? "" : "s"}
                    </p>
                  </div>
                  <div className="rounded-lg border p-4">
                    <p className="text-sm text-stone-500">Public listing</p>
                    <b className="mt-2 inline-block rounded bg-stone-100 px-2 py-1 text-sm">
                      {room.isPublished ? "Published" : "Hidden"}
                    </b>
                  </div>
                </div>
              </section>
              <section className="min-h-64 overflow-hidden rounded-xl border border-stone-200 bg-white">
                <header className="border-b px-5 py-5">
                  <h3 className="font-semibold">Current Occupants</h3>
                  <p className="mt-1 text-sm text-stone-500">
                    Tenants with an active lease in this room.
                  </p>
                </header>
                {room.occupantsList?.length ? (
                  <div className="divide-y">
                    {room.occupantsList.map((person) => (
                      <div
                        key={person.tenantId}
                        className="flex items-center gap-3 p-5"
                      >
                        <span className="grid size-10 place-items-center rounded-full bg-blue-50 font-semibold text-blue-700">
                          {person.tenantName?.[0] || "T"}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="font-medium">{person.tenantName}</p>
                          <p className="text-sm text-stone-500">
                            Lease since {fmtDate(person.leaseStart)}
                          </p>
                        </div>
                        <button type="button" onClick={() => removeOccupant(person)}
                          disabled={removingOccupant !== null}
                          className="ml-auto shrink-0 rounded-lg border border-red-200 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
                          {removingOccupant === person.tenantId ? "Removing..." : "Remove"}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="grid min-h-48 place-items-center p-6 text-center">
                    <div>
                      <p className="text-lg font-semibold">
                        No active occupants
                      </p>
                      <p className="mt-2 text-sm text-stone-500">
                        This room currently has{" "}
                        {Math.max(
                          0,
                          (room.capacity || 0) - (room.occupants || 0),
                        )}{" "}
                        available slots.
                      </p>
                    </div>
                  </div>
                )}
              </section>
              <section className="min-h-64 overflow-hidden rounded-xl border border-stone-200 bg-white">
                <header className="border-b px-5 py-5">
                  <h3 className="font-semibold">Public Website</h3>
                </header>
                <div className="p-5">
                  <p className="text-sm text-stone-600">
                    {room.isPublished ? "Listed when available" : "Listing hidden"}
                  </p>
                  <p className="mt-2 text-sm text-stone-600">
                    {room.showInGallery ? "Room photos enabled for the listing" : "Room photos hidden from the listing"}
                  </p>
                  <button
                    onClick={() => openForm(room)}
                    className="mt-3 rounded-lg border px-3 py-2 text-sm"
                  >
                    Edit listing settings
                  </button>
                </div>
              </section>
              <section className="overflow-hidden rounded-xl border border-stone-200 bg-white lg:col-span-2">
                <header className="flex items-center justify-between border-b px-5 py-5">
                  <div>
                    <h3 className="font-semibold">Lease History</h3>
                    <p className="mt-1 text-sm text-stone-500">
                      Every lease recorded for this room.
                    </p>
                  </div>
                  <span className="rounded bg-stone-100 px-2 py-1 text-xs text-stone-600">
                    {room.leases?.length || 0} leases
                  </span>
                </header>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[700px] text-left text-sm">
                    <thead className="bg-stone-50 text-xs uppercase text-stone-500">
                      <tr>
                        {[
                          "Tenant",
                          "Lease",
                          "Lease period",
                          "Monthly rent",
                          "Status",
                        ].map((x) => (
                          <th key={x} className="px-4 py-3">
                            {x}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {room.leases?.map((lease) => (
                        <tr key={lease.id}>
                          <td className="px-4 py-3">
                            <button type="button" onClick={() => navigate(
                              `/admin/tenants?tenant=${encodeURIComponent(lease.tenantId)}&view=profile&from=room&roomId=${encodeURIComponent(room.id)}`,
                            )} className="text-left text-blue-700 hover:underline">
                              {lease.tenantName}
                            </button>
                          </td>
                          <td className="px-4 py-3">
                            <button type="button" onClick={() => navigate(
                              `/admin/leases?lease=${encodeURIComponent(lease.id)}&view=detail&from=room&roomId=${encodeURIComponent(room.id)}`,
                            )} className="text-left text-blue-700 hover:underline">
                              {lease.leaseNumber}
                            </button>
                          </td>
                          <td className="px-4 py-3">
                            {fmtDate(lease.startDate)} –{" "}
                            {lease.endDate
                              ? fmtDate(lease.endDate)
                              : "Open-ended"}
                          </td>
                          <td className="px-4 py-3">
                            {money(lease.monthlyRent)}
                          </td>
                          <td className="px-4 py-3">
                            <span className="rounded bg-emerald-50 px-2 py-1 text-xs capitalize text-emerald-700">
                              {lease.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!room.leases?.length && (
                    <p className="p-10 text-center text-sm text-stone-500">
                      No lease history recorded for this room.
                    </p>
                  )}
                </div>
              </section>
            </div>
          </>
        )}
        {tenantRoom && (
          <RoomTenantsDialog room={tenantRoom} onClose={() => setTenantRoom(null)} />
        )}
        {previewPhoto && activePhoto && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Room image preview"
            onClick={(event) => {
              if (event.target === event.currentTarget) setPreviewPhoto(null);
            }}
            className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/85 p-4 sm:p-8"
          >
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                setPreviewPhoto(null);
              }}
              aria-label="Close image preview"
              className="absolute right-5 top-5 grid size-11 place-items-center rounded-full bg-white/15 text-3xl text-white hover:bg-white/25"
            >
              <X size={25} aria-hidden="true" />
            </button>
            {galleryPhotos.length > 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  changePhoto(-1);
                }}
                aria-label="Previous room image"
                className="absolute left-3 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full bg-white/20 text-3xl text-white hover:bg-white/30 sm:left-6"
              >
                <ChevronLeft size={28} aria-hidden="true" />
              </button>
            )}
            <RoomPhotoImage
              onClick={(e) => e.stopPropagation()}
              photoId={activePhoto.id}
              alt={room.name || room.roomCode}
              className="max-h-[88vh] max-w-[88vw] rounded-lg object-contain shadow-2xl"
            />
            {galleryPhotos.length > 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  changePhoto(1);
                }}
                aria-label="Next room image"
                className="absolute right-3 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full bg-white/20 text-3xl text-white hover:bg-white/30 sm:right-6"
              >
                <ChevronRight size={28} aria-hidden="true" />
              </button>
            )}
            <span className="absolute bottom-5 rounded-full bg-black/60 px-3 py-1 text-sm text-white">
              {activePhotoIndex + 1} / {galleryPhotos.length}
            </span>
          </div>
        )}
      </div>
    </AdminFrame>
  );
}

function RoomTenantsDialog({ room, onClose }) {
  const dialogRef = useRef(null);
  const [occupants, setOccupants] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog.open) dialog.showModal();
    const controller = new AbortController();
    api(`/api/admin/rooms/${room.id}`, { signal: controller.signal })
      .then((details) => setOccupants(details.occupantsList || []))
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [room.id]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="room-tenants-title"
      onClose={onClose}
      className="m-auto max-h-[80vh] w-11/12 max-w-lg overflow-y-auto rounded-2xl border border-stone-200 bg-white shadow-xl backdrop:bg-black/40"
    >
      <header className="flex items-start justify-between gap-4 border-b p-5">
        <div>
          <h2 id="room-tenants-title" className="text-lg font-semibold">Current tenants</h2>
          <p className="mt-1 text-sm text-stone-500">{roomOptionName(room)}</p>
        </div>
        <button
          type="button"
          onClick={() => dialogRef.current.close()}
          aria-label="Close tenant list"
          className="grid size-9 shrink-0 place-items-center rounded-lg hover:bg-stone-100"
        >
          <X size={18} />
        </button>
      </header>
      {occupants?.length ? (
        <ul className="divide-y">
          {occupants.map((person) => (
            <li key={`${person.tenantId}-${person.leaseStart}`} className="px-5 py-4">
              <Link to={`/admin/tenants?tenant=${person.tenantId}&view=profile`} state={{ adminPrevious: true }} className="font-medium text-blue-700 hover:underline">
                {person.tenantName}
              </Link>
              <p className="mt-1 text-sm text-stone-500">Lease since {fmtDate(person.leaseStart)}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="p-5 text-sm text-stone-600" role={error ? "alert" : "status"}>
          {error || (occupants ? "No active tenants." : "Loading tenants…")}
        </p>
      )}
    </dialog>
  );
}

function RoomActions({ open, onOpen, onClose, onView, onEdit, onDelete }) {
  const [pos, setPos] = useState(null),
    ref = useRef(null);
  function toggle() {
    if (open) {
      onClose();
      return;
    }
    const r = ref.current.getBoundingClientRect();
    setPos({
      top: Math.min(r.bottom + 6, window.innerHeight - 150),
      left: Math.max(8, r.right - 170),
    });
    onOpen();
  }
  useEffect(() => {
    if (!open) return;
    const close = (e) => {
      if (!e.target.closest("[data-room-menu]")) onClose();
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open, onClose]);
  const action = (fn) => {
    onClose();
    fn();
  };
  return (
    <>
      <button
        ref={ref}
        data-room-menu
        onClick={toggle}
        aria-expanded={open}
        className="inline-flex items-center gap-1 rounded-lg border px-3 py-2 text-sm"
      >
        Actions
        <ChevronDown size={14} />
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            data-room-menu
            style={{
              position: "fixed",
              top: pos.top,
              left: pos.left,
              zIndex: 1000,
            }}
            className="grid min-w-40 rounded-xl border border-stone-200 bg-white py-1 text-sm shadow-xl"
          >
            <button
              onClick={() => action(onView)}
              className="px-4 py-2.5 text-left hover:bg-stone-50"
            >
              View
            </button>
            <button
              onClick={() => action(onEdit)}
              className="px-4 py-2.5 text-left hover:bg-stone-50"
            >
              Edit
            </button>
            <button
              onClick={() => action(onDelete)}
              className="px-4 py-2.5 text-left text-red-600 hover:bg-red-50"
            >
              Delete
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}

function tenancyMonthLabel(lease) {
  const count = Number(lease.tenancyMonth) || 1;
  const suffix = count % 100 >= 11 && count % 100 <= 13
    ? "th" : count % 10 === 1 ? "st" : count % 10 === 2 ? "nd" : count % 10 === 3 ? "rd" : "th";
  return `${count}${suffix} month`;
}

function LeaseEditor({ lease, tenants, rooms, onCancel, onSave, restoring = false }) {
  const [roomId, setRoomId] = useState(lease ? String(lease.roomId) : "");
  const [rent, setRent] = useState(() => lease ? Number(lease.monthlyRent ?? 0).toFixed(2) : "");
  const rentAmount = Number(rent || 0);
  const [depositEnabled, setDepositEnabled] = useState(
    Boolean(lease?.securityDeposit),
  );
  const [depositTouched, setDepositTouched] = useState(false);
  const existingDeposit = Number(lease?.securityDeposit || 0);
  const selectedDeposit = depositEnabled
    ? lease && !depositTouched && existingDeposit !== Number(lease.monthlyRent || 0)
      ? existingDeposit
      : rentAmount
    : 0;
  const [busy, setBusy] = useState(false);
  const [restoreDateError, setRestoreDateError] = useState("");
  const [leaseAmountError, setLeaseAmountError] = useState("");
  const tenantOptions =
    lease &&
    lease.tenantId &&
    !tenants.some((item) => String(item.id) === String(lease.tenantId))
      ? [
          ...tenants,
          {
            id: lease.tenantId,
            name: lease.tenantName || `Tenant ${lease.tenantId}`,
          },
        ]
      : tenants;
  const roomOptions =
    lease &&
    lease.roomId &&
    !rooms.some((item) => String(item.id) === String(lease.roomId))
      ? [
          ...rooms,
          {
            id: lease.roomId,
            roomCode: lease.roomCode,
            name: lease.roomName,
            monthlyRate: Number(lease.monthlyRent || 0),
            capacity: 1,
            occupants: 1,
            status: "occupied",
          },
        ]
      : rooms;
  const room = roomOptions.find((item) => String(item.id) === roomId);
  const maximumRent = room ? roomRentPerTenant(room) : 0;
  async function submit(event) {
    event.preventDefault();
    const data = Object.fromEntries(
      new FormData(event.currentTarget).entries(),
    );
    for (const key of ["tenantId", "roomId", "monthlyDueDay"])
      data[key] = Number(data[key] || 1);
    data.monthlyRent = Number(data.monthlyRent || 0);
    data.securityDeposit = Number(data.securityDeposit || 0);
    data.advanceLastMonthRent = Number(data.advanceLastMonthRent || 0);
    data.endDate = data.endDate || null;
    if (lease && data.monthlyRent > maximumRent) {
      setLeaseAmountError(`Tenant monthly rent cannot exceed ${money(maximumRent)} for this room.`);
      return;
    }
    if (lease && data.securityDeposit > data.monthlyRent) {
      setLeaseAmountError("Security deposit cannot exceed one month of tenant rent.");
      return;
    }
    setLeaseAmountError("");
    if (restoring && data.endDate) {
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-US", {
          timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit",
        }).formatToParts(new Date()).map(({ type, value }) => [type, value]),
      );
      const today = `${parts.year}-${parts.month}-${parts.day}`;
      if (data.endDate <= today) {
        setRestoreDateError("Choose an end date after today to restore this lease.");
        setBusy(false);
        return;
      }
    }
    setRestoreDateError("");
    setBusy(true);
    try {
      await onSave(data);
    } finally {
      setBusy(false);
    }
  }
  const input =
    "mt-1.5 w-full rounded-lg border border-stone-200 bg-white px-4 py-3 text-sm outline-none focus:border-blue-500";
  return (
    <form
      onSubmit={submit}
      className="overflow-hidden rounded-xl border border-stone-200 bg-white shadow-sm"
    >
      <div className="min-w-0">
          <section
            id="lease-details"
            className="scroll-mt-6 border-b border-stone-200 p-5 sm:p-6"
          >
            <h3 className="mb-6 text-xl font-semibold">Lease Details</h3>
            <div className="grid gap-x-5 gap-y-5 sm:grid-cols-2">
              <label className="block text-sm font-medium text-stone-700">
                Tenant <span className="text-red-500">*</span>
                <select
                  required
                  name="tenantId"
                  defaultValue={lease?.tenantId || ""}
                  className={input}
                >
                  <option value="" disabled hidden>
                    Select tenant
                  </option>
                  {tenantOptions.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
                {tenantOptions.length === 0 && (
                  <span className="mt-1 block text-xs text-stone-500">
                    No active tenants without a lease are available.
                  </span>
                )}
              </label>
              <label className="block text-sm font-medium text-stone-700">
                Room <span className="text-red-500">*</span>
                <select
                  required
                  name="roomId"
                  value={roomId}
                  onChange={(event) => {
                    const nextRoomId = event.target.value;
                    setRoomId(nextRoomId);
                    const nextRoom = roomOptions.find(
                      (item) => String(item.id) === nextRoomId,
                    );
                    if (nextRoom) setRent(roomRentPerTenant(nextRoom).toFixed(2));
                  }}
                  className={input}
                >
                  <option value="" disabled hidden>
                    Select room
                  </option>
                  {roomOptions.map((item) => (
                    <option
                      key={item.id}
                      value={item.id}
                      disabled={!canLeaseRoom(item, lease?.roomId)}
                    >
                      {roomOptionName(item)} — {roomOccupancyLabel(item)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm font-medium text-stone-700">
                Start Date <span className="text-red-500">*</span>
                <input
                  required
                  name="startDate"
                  type="date"
                  defaultValue={String(lease?.startDate || "").slice(0, 10)}
                  className={input}
                />
              </label>
              <label className="block text-sm font-medium text-stone-700">
                End Date
                <input
                  name="endDate"
                  type="date"
                  defaultValue={String(lease?.endDate || "").slice(0, 10)}
                  onChange={() => setRestoreDateError("")}
                  className={input}
                />
                {restoreDateError && <span role="alert" className="mt-2 block text-xs text-red-700">{restoreDateError}</span>}
                <span className="mt-2 block text-xs font-normal text-stone-500">
                  Leave empty for an open-ended lease.
                </span>
              </label>
              <label className="block text-sm font-medium text-stone-700">
                Status <span className="text-red-500">*</span>
                {restoring ? <><input type="hidden" name="status" value="active" />
                  <input value="Active" readOnly aria-label="Status" className={`${input} bg-stone-50`} /></>
                : lease ? <select name="status" defaultValue={lease.status} className={input}>
                  <option value="active">Active</option>
                  <option value="ended">Ended</option>
                  <option value="terminated">Cancelled</option>
                </select> : <><input type="hidden" name="status" value="active" />
                  <input value="Active" readOnly className={`${input} bg-stone-50`} /></>}
              </label>
            </div>
          </section>
          <section
            id="payment-terms"
            className="scroll-mt-6 border-b border-stone-200 p-5 sm:p-6"
          >
            <h3 className="mb-6 text-lg font-semibold">Payment Terms</h3>
            <div className="grid gap-5 sm:grid-cols-2">
              <div>
                <label className="block text-sm font-medium text-stone-700">
                  Tenant Monthly Rent
                </label>
                <div className="mt-1.5 flex overflow-hidden rounded-lg border border-stone-200 bg-white">
                  <span className="grid w-12 shrink-0 place-items-center border-r border-stone-200 text-sm text-stone-500">
                    ₱
                  </span>
                  <input
                    name="monthlyRent"
                    type="number"
                    step="0.01"
                    min="0"
                    max={lease && room ? maximumRent : undefined}
                    value={rent}
                    onChange={(event) => {
                      setRent(event.target.value);
                      setLeaseAmountError("");
                    }}
                    required
                    className="w-full px-4 py-3 text-sm outline-none"
                  />
                </div>
                <p className="mt-2 text-xs text-stone-500">
                  Set from the selected room’s total monthly rate divided by its
                  capacity.
                </p>
                {lease && room && <p className="mt-1 text-xs text-stone-500">Maximum: {money(maximumRent)} per month.</p>}
              </div>
              <div>
                <div className="h-[21px]" aria-hidden="true" />
                <button
                  type="button"
                  role="switch"
                  aria-checked={depositEnabled}
                  onClick={() => {
                    setDepositTouched(true);
                    setDepositEnabled((value) => !value);
                    setLeaseAmountError("");
                  }}
                  className="flex min-h-12 items-center gap-2 text-sm font-medium text-stone-800"
                >
                  <span
                    className={`relative inline-flex h-6 w-11 items-center rounded-full transition ${depositEnabled ? "bg-blue-600" : "bg-stone-300"}`}
                  >
                    <span
                      className={`inline-block size-5 rounded-full bg-white shadow transition-transform ${depositEnabled ? "translate-x-[22px]" : "translate-x-0.5"}`}
                    />
                  </span>
                  Add Security Deposit
                </button>
                <input type="hidden" name="securityDeposit" value={selectedDeposit.toFixed(2)} />
                <p className="mt-2 text-xs leading-5 text-stone-500">
                  {lease && depositEnabled && !depositTouched && existingDeposit !== Number(lease.monthlyRent || 0)
                    ? `Existing deposit of ${money(existingDeposit)} is retained. Toggle off and on to use one month of rent.`
                    : "When enabled, the deposit equals one month of the selected room's per-tenant rent."}
                </p>
              </div>
              <div className="rounded-lg bg-stone-50 p-4 sm:col-span-2">
                <p className="text-sm text-stone-500">Move-in total</p>
                <p className="mt-1 text-lg font-semibold">
                  {money(rentAmount + selectedDeposit)}
                </p>
                <p className="mt-1 text-xs text-stone-500">
                  Move-in rent plus selected security deposit.
                </p>
              </div>
            </div>
            {leaseAmountError && <p role="alert" className="mt-3 text-sm text-red-700">{leaseAmountError}</p>}
            {lease && (
              <div className="mt-5 max-w-xl">
                <label className="block text-sm font-medium text-stone-700">
                  Monthly Due Day (legacy lease term){" "}
                  <span className="text-red-500">*</span>
                  <input
                    name="monthlyDueDay"
                    type="number"
                    min="1"
                    max="31"
                    required
                    onInput={(event) => {
                      const digits = event.currentTarget.value.replace(/\D/g, "").slice(0, 2);
                      event.currentTarget.value = digits && Number(digits) > 31 ? "31" : digits;
                    }}
                    defaultValue={lease.monthlyDueDay || 1}
                    className={input}
                  />
                </label>
              </div>
            )}
            {!lease && (
              <>
                <input type="hidden" name="monthlyDueDay" value="1" />
                <input
                  type="hidden"
                  name="advanceLastMonthRent"
                  value={lease?.advanceLastMonthRent || 0}
                />
                <div className="mt-5 rounded-lg border border-blue-100 bg-blue-50 p-4 text-sm leading-6 text-blue-600">
                  <p className="font-semibold">Move-in anniversary billing</p>
                  <p>
                    The system creates one move-in invoice containing
                    first-month rent and, when selected, a Security Deposit
                    charge. The paid deposit is automatically recorded as a
                    credit on the final-month billing; later rent invoices are
                    issued before each monthly anniversary.
                  </p>
                </div>
              </>
            )}
          </section>
          <section id="lease-notes" className="scroll-mt-6 p-5 sm:p-6">
            <label className="block text-sm font-medium text-stone-700">
              Notes
              <textarea
                name="terms"
                rows="4"
                defaultValue={lease?.terms || ""}
                className="mt-2 w-full rounded-lg border border-stone-200 px-4 py-3 outline-none focus:border-blue-500"
              />
            </label>
          </section>
      </div>
      <div className="flex justify-end gap-3 border-t border-stone-200 bg-stone-50/50 px-5 py-4 sm:px-6">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg border border-stone-300 bg-white px-4 py-2.5 text-sm text-stone-600 hover:bg-stone-50"
        >
          Cancel
        </button>
        <button
          disabled={busy}
          type="submit"
          className="rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
        >
          <WalletCards className="mr-2 inline" size={15} />
          {busy ? "Saving…" : restoring ? "Save and restore" : "Save Lease"}
        </button>
      </div>
    </form>
  );
}

function RestoreLeaseDialog({ lease, tenants, rooms, error, onClose, onSave }) {
  return <div className="fixed inset-0 z-[1100] flex items-center justify-center bg-black/50 p-4" role="presentation">
    <div role="dialog" aria-modal="true" aria-label={`Restore lease ${lease.leaseNumber}`}
      className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-xl bg-white shadow-xl">
      <div className="flex items-start justify-between gap-4 border-b p-5">
        <div>
          <h3 className="text-xl font-semibold">Restore lease {lease.leaseNumber}</h3>
          <p className="mt-1 text-sm text-stone-500">Review and fill in the lease details before restoring it.</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close restore lease"
          className="grid size-9 shrink-0 place-items-center rounded-lg text-stone-500 hover:bg-stone-100 hover:text-stone-800">
          <X size={20} />
        </button>
      </div>
      {error && <p role="alert" className="m-5 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <LeaseEditor lease={lease} tenants={tenants} rooms={rooms} restoring onCancel={onClose} onSave={onSave} />
    </div>
  </div>;
}

function InvoiceDocument({ lease, invoice, onClose }) {
  const [notes, setNotes] = useState(null);
  const [noteError, setNoteError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setNotes(null);
    setNoteError("");
    api(`/api/admin/billings/${invoice.id}/promissory-notes`, { signal: controller.signal })
      .then(setNotes).catch(e => { if (!controller.signal.aborted) setNoteError(e.message); });
    return () => controller.abort();
  }, [invoice.id]);
  const rentAmount = Number(
    invoice?.rentDue ||
      invoice?.monthlyRent ||
      (invoice?.type === "rent" ? lease?.monthlyRent : 0) ||
      0,
  );
  const chargeRows = [
    ...(rentAmount > 0
      ? [
          {
            description: `Room rent (${fmtDate(invoice.periodStart)} - ${fmtDate(invoice.periodEnd)})`,
            amount: rentAmount,
          },
        ]
      : []),
    ...(invoice?.charges || []),
  ];
  const paid = Number(invoice?.amountPaid || 0),
    balance = Math.max(
      0,
      Number(invoice?.balance ?? Number(invoice?.total || 0) - paid),
    );
  const invoiceDate = (value) => (value ? fmtDate(value) : "—");
  const latestPaymentDate = (invoice?.payments || [])
    .filter((payment) => payment.status === "confirmed" && payment.paidAt)
    .sort((a, b) => new Date(b.paidAt) - new Date(a.paidAt))[0]?.paidAt;
  const displayedDate =
    invoice?.status === "paid"
      ? invoiceDate(
          latestPaymentDate || invoice?.issuedDate || invoice?.createdAt,
        )
      : fmtDate(new Date());
  const tenantContact = [lease?.tenantPhone, lease?.tenantEmail]
    .filter((value) => String(value || "").trim())
    .join(" | ");
  const paymentUrl = "https://jollibhauz.freedev.app/portal/payment-methods";
  return (
    <div className="invoice-print-root fixed inset-0 z-[80] overflow-y-auto bg-stone-100 p-4 sm:p-8">
      <style>{`@media print {
  @page {
    size: letter;
    margin: 0.25in;
  }

  html,
  body {
    width: 8in !important;
    height: 10.5in !important;
    margin: 0 !important;
    overflow: hidden !important;
  }

  body * {
    visibility: hidden !important;
  }

  .invoice-print-root,
  .invoice-print-root * {
    visibility: visible !important;
  }

  .invoice-print-root {
    position: absolute !important;
    top: 0 !important;
    left: 0 !important;
    width: 8in !important;
    height: 10.5in !important;
    min-height: 0 !important;
    padding: 0 !important;
    overflow: hidden !important;
    background: #fff !important;
  }

  .invoice-paper {
    display: flex !important;
    width: 8in !important;
    height: 10.5in !important;
    max-width: none !important;
    min-height: 0 !important;
    max-height: 10.5in !important;
    overflow: hidden !important;
    border: 0 !important;
    box-shadow: none !important;
  }

  .invoice-paper > header {
    gap: 10px !important;
    padding: 12px 22px !important;
    color: #fff !important;
    background: #1e293b !important;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }

  .invoice-paper > header h1 {
    font-size: 22px !important;
  }

  .invoice-paper > header h2 {
    font-size: 17px !important;
  }

  .invoice-paper > div {
    padding: 14px 22px !important;
  }

  .invoice-paper > div > div:first-child {
    padding-bottom: 8px !important;
  }

  .invoice-paper > div > div:nth-child(2) {
    gap: 10px !important;
    margin-top: 12px !important;
  }

  .invoice-paper > div > div:nth-child(2) > section {
    padding: 10px !important;
  }

  .invoice-paper section.mt-8 {
    margin-top: 14px !important;
  }

  .invoice-paper section.mt-8 h3 {
    margin-bottom: 6px !important;
    font-size: 14px !important;
  }

  .invoice-paper table th,
  .invoice-paper table td {
    padding: 5px 9px !important;
    font-size: 9pt !important;
    line-height: 1.15 !important;
  }

  .invoice-paper .max-w-sm > div {
    padding: 5px 10px !important;
  }

  .invoice-paper section.mt-auto {
    padding-top: 14px !important;
  }

  .invoice-paper section.mt-auto h3 {
    font-size: 14px !important;
  }

  .invoice-paper section.mt-auto p,
  .invoice-paper section.mt-auto a {
    margin-top: 5px !important;
    font-size: 9pt !important;
    line-height: 1.2 !important;
  }

  .invoice-paper footer {
    gap: 8px !important;
    margin-top: 12px !important;
    padding-top: 7px !important;
    font-size: 8pt !important;
  }

  .invoice-paper section,
  .invoice-paper tr,
  .invoice-paper footer {
    break-inside: avoid !important;
  }

  .invoice-no-print {
    display: none !important;
  }
}`}</style>
      <div className="invoice-no-print mx-auto mb-4 flex max-w-5xl justify-end gap-2">
        <button
          onClick={onClose}
          className="rounded-lg border border-stone-300 bg-white px-4 py-2.5 text-sm"
        >
          ← &nbsp; Back
        </button>
        <button
          disabled={!notes} onClick={() => window.print()}
          className="rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white"
        >
          Print invoice
        </button>
      </div>
      <article className="invoice-paper mx-auto flex min-h-[10.5in] max-w-5xl flex-col overflow-hidden rounded-lg border border-stone-200 bg-white shadow-sm">
        <header className="flex flex-wrap items-center justify-between gap-5 bg-slate-800 px-8 py-6 text-white sm:px-10">
          <div>
            <h1 className="text-3xl font-bold tracking-tight">JolliBHauz</h1>
            <p className="mt-1 text-sm text-slate-200">
              Compact Rooms for Students and Working Tenants.
            </p>
          </div>
          <div className="text-right">
            <h2 className="text-2xl font-bold tracking-wide">
              BILLING INVOICE
            </h2>
            <p className="mt-1"># {invoice?.invoiceNumber}</p>
          </div>
        </header>
        <div className="flex flex-1 flex-col px-8 py-7 sm:px-10">
          <div className="border-b border-slate-300 pb-5 text-sm text-stone-700">
            <p>Daet, Camarines Norte</p>
          </div>
          <div className="mt-6 grid gap-4 md:grid-cols-2">
            <section className="rounded border border-slate-300 bg-slate-50 p-5">
              <h3 className="text-sm font-bold uppercase tracking-wide">
                Bill To
              </h3>
              <p className="mt-3 text-lg font-bold">
                {lease?.tenantName || invoice?.tenantName}
              </p>
              <p className="mt-1 text-stone-700">
                {lease?.roomName ||
                  lease?.roomCode ||
                  invoice?.roomName ||
                  invoice?.roomCode}
              </p>
              {tenantContact && (
                <p className="mt-3 text-sm text-stone-600">{tenantContact}</p>
              )}
            </section>
            <section className="rounded border border-slate-300 bg-slate-50 p-5">
              <h3 className="text-sm font-bold uppercase tracking-wide">
                Document Details
              </h3>
              <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                <dt className="font-semibold">Date</dt>
                <dd>{displayedDate}</dd>
                <dt className="font-semibold">Period</dt>
                <dd>
                  {invoice?.periodStart
                    ? `${fmtDate(invoice.periodStart)} - ${fmtDate(invoice.periodEnd)}`
                    : "—"}
                </dd>
                <dt className="font-semibold">Due</dt>
                <dd>{invoiceDate(invoice?.dueDate)}</dd>
                <dt className="font-semibold">Status</dt>
                <dd className="capitalize">
                  {String(invoice?.status || "").replaceAll("_", " ")}
                </dd>
              </dl>
            </section>
          </div>
          <section className="mt-8">
            <h3 className="mb-3 text-lg font-bold uppercase">
              Itemized Charges
            </h3>
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="bg-slate-100 text-left uppercase">
                  <th className="border border-slate-300 px-4 py-3">
                    Description
                  </th>
                  <th className="w-44 border border-slate-300 px-4 py-3 text-right">
                    Amount
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td colSpan={2} className="border border-slate-300 px-4 py-3">
                    Lease:{" "}
                    <span className="text-blue-700">
                      {invoice?.leaseNumber || lease?.leaseNumber}
                    </span>
                  </td>
                </tr>
                {chargeRows.map((item, index) => (
                  <tr key={`${item.description}-${index}`}>
                    <td className="border border-slate-300 px-4 py-3">
                      {item.description}
                    </td>
                    <td className="border border-slate-300 px-4 py-3 text-right">
                      {money(item.amount)}
                    </td>
                  </tr>
                ))}
                {chargeRows.length === 0 && (
                  <tr>
                    <td className="border border-slate-300 px-4 py-3">
                      Billing charges
                    </td>
                    <td className="border border-slate-300 px-4 py-3 text-right">
                      {money(invoice?.total)}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            <div className="ml-auto w-full max-w-sm text-sm">
              <div className="flex justify-between border-x border-b border-slate-300 bg-slate-50 px-4 py-3">
                <span>Subtotal</span>
                <span>{money(invoice?.total)}</span>
              </div>
              <div className="flex justify-between border-x border-b border-slate-300 bg-slate-50 px-4 py-3">
                <span>Payments Applied</span>
                <span>{money(paid)}</span>
              </div>
              <div className="flex justify-between border-x border-b border-slate-300 bg-blue-50 px-4 py-3 font-bold">
                <span>Balance Due</span>
                <span>{money(balance)}</span>
              </div>
            </div>
          </section>
          <section className={`mt-auto grid gap-5 pt-12 ${notes?.length ? "sm:grid-cols-2 print:grid-cols-2" : ""}`}>
            <div>
            <h3 className="text-lg font-bold uppercase">Payment Reminder</h3>
            {balance > 0 ? (
              <>
                <p className="mt-2 text-sm">
                  Payment can be made via bank transfer or check using the
                  details provided here:
                </p>
                <a
                  href={paymentUrl}
                  className="mt-2 inline-block font-semibold text-blue-700"
                >
                  {paymentUrl}
                </a>
              </>
            ) : (
              <p className="mt-3 text-sm">
                Thank you. This invoice has been paid in full.
              </p>
            )}
            <p className="mt-5 text-sm">
              For inquiries, please contact the property management team.
            </p>
            {balance > 0 && (
              <p className="mt-3 text-sm italic">
                Please make your payment by the due date to avoid late fees.
              </p>
            )}
            </div>
            {notes?.length > 0 && <div>
              <h3 className="text-lg font-bold uppercase">Promissory note</h3>
              <p className="mt-3 whitespace-pre-wrap break-words text-sm">{displayedPromise(notes[0].note)}</p>
              {notes[0].reason && <p className="mt-2 whitespace-pre-wrap break-words text-sm"><strong>Reason:</strong> {notes[0].reason}</p>}
            </div>}
            {noteError && <p role="alert">Could not load promissory notes. {noteError}</p>}
          </section>
          <footer className="mt-12 flex flex-wrap justify-between gap-3 border-t border-slate-300 pt-4 text-xs italic text-slate-500">
            <span>
              This is a system-generated document and does not require a
              signature.
            </span>
            <span>JolliBHauz</span>
          </footer>
        </div>
      </article>
    </div>
  );
}

function paymentNumber(payment) {
  const date =
    String(payment.paidAt || "")
      .slice(0, 7)
      .replace("-", "") || "000000";
  return `PAY-${date}-${String(payment.id).padStart(5, "0")}`;
}
function paymentForLabel(value, description) {
  const labels = {
    billing: "Billing",
    room_rent: "Monthly Rent",
    wifi: "WiFi",
    water: "Water",
    electric: "Electricity",
    security_deposit: "Security Deposit",
    other: description || "Other",
  };
  return labels[value] || "Room Rent";
}

function paymentBillItems(payment) {
  let snapshot = payment?.billItemsSnapshot;
  if (typeof snapshot === "string") {
    try {
      snapshot = JSON.parse(snapshot);
    } catch {
      snapshot = null;
    }
  }
  return Array.isArray(snapshot)
    ? snapshot.filter((item) => item && typeof item === "object")
    : [];
}

function hasPaymentBillItemsSnapshot(payment) {
  let snapshot = payment?.billItemsSnapshot;
  if (typeof snapshot === "string") {
    try {
      snapshot = JSON.parse(snapshot);
    } catch {
      return false;
    }
  }
  if (!Array.isArray(snapshot)) return false;

  // Charge-specific snapshots have a database charge id. Older snapshots
  // contained every billed item and cannot safely be used as payment detail.
  if (snapshot.length === 0) return true;
  return snapshot.every(
    (item) =>
      item &&
      typeof item === "object" &&
      (String(item.type || "").toLowerCase() === "room_rent" ||
        Number.isFinite(Number(item.chargeId))),
  );
}

function billingItemLabel(item) {
  const type = String(item?.type || "other").toLowerCase();
  const description = String(item?.description || "").trim();
  if (type === "room_rent") return "Monthly Rent";
  if (type === "other") return description || "Other";
  const typeLabel = paymentForLabel(type);
  if (!description || description.toLowerCase() === typeLabel.toLowerCase()) {
    return typeLabel;
  }
  return `${typeLabel} — ${description}`;
}

function paymentDetailsPurpose(payment) {
  if (
    payment.method === "security_deposit_credit" &&
    payment.invoiceNumber
  ) {
    return `Security Deposit — ${payment.invoiceNumber}`;
  }
  const savedItems = paymentBillItems(payment);
  if (hasPaymentBillItemsSnapshot(payment)) {
    return [...new Set(savedItems.map(billingItemLabel))].join(", ") || "Billing";
  }
  if (payment.paymentFor !== "billing" || !payment.billingDetails) {
    return paymentForLabel(payment.paymentFor, payment.description);
  }
  const billing = payment.billingDetails;
  const paidCents = Math.round(Number(payment.amount || 0) * 100);
  const items = [];
  const rentAmount = Number(billing.rentDue ?? billing.monthlyRent ?? 0);
  if (billing.type === "rent" && rentAmount > 0) {
    items.push({ label: "Room Rent", amount: rentAmount });
  }
  (billing.charges || []).forEach((charge) => {
    const amount = Number(charge.amount || 0);
    if (amount <= 0) return;
    const type = String(charge.type || "other").toLowerCase();
    const label =
      type === "other"
        ? String(charge.description || "Other")
        : paymentForLabel(type);
    items.push({ label, amount });
  });
  const matches = [
    ...new Set(
      items
        .filter((item) => Math.round(item.amount * 100) === paidCents)
        .map((item) => item.label),
    ),
  ];
  if (matches.length === 1) return matches[0];
  const charges = (billing.charges || [])
    .map((charge) => {
      const type = String(charge.type || "other").toLowerCase();
      return {
        label:
          type === "other"
            ? String(charge.description || "Other")
            : paymentForLabel(type),
        amount: Number(charge.amount || 0),
      };
    })
    .filter((charge) => charge.amount > 0);
  const amountPaid = Number(billing.amountPaid || 0);
  const balance = Number(billing.balance || 0);
  const isPartial =
    billing.status === "partially_paid" || (amountPaid > 0 && balance > 0);
  const partialMatches = charges
    .filter((charge) => paidCents > 0 && charge.amount * 100 > paidCents)
    .sort((a, b) => a.amount - b.amount);
  if (isPartial && partialMatches.length > 0) {
    return `Partial payment — ${partialMatches[0].label}`;
  }
  return "Billing";
}

function PaymentReceiptDocument({
  payment,
  lease,
  billing,
  onClose,
  showAllBillingItems = false,
}) {
  const paidDate = payment.paidAt
    ? new Date(payment.paidAt).toLocaleDateString("en-US", {
        month: "long",
        day: "2-digit",
        year: "numeric",
      })
    : "—";
  const coverageStart = billing?.periodStart || payment.periodStart;
  const coverageEnd = billing?.periodEnd || payment.periodEnd;
  const coverage =
    coverageStart
      ? `${fmtDate(coverageStart)} - ${fmtDate(coverageEnd)}`
      : payment.coverageMonth
        ? new Date(`${payment.coverageMonth}T00:00:00`).toLocaleDateString(
            "en-US",
            { month: "short", year: "numeric" },
          )
        : "—";
  const balance = Number(billing?.balance ?? 0);
  const receiptPayment = {
    ...payment,
    billingDetails: payment.billingDetails || billing,
  };
  const isDepositCredit = payment.method === "security_deposit_credit";
  const hasSavedBillingItems = hasPaymentBillItemsSnapshot(payment);
  const savedBillingItems = paymentBillItems(payment);
  const billingRent = Number(
    billing?.rentDue ||
      billing?.monthlyRent ||
      (billing?.type === "rent" ? lease?.monthlyRent : 0) ||
      0,
  );
  const allBillingItems = billing
    ? [
        ...(billingRent > 0
          ? [
              {
                type: "room_rent",
                description: "Monthly Rent",
                amount: billingRent,
              },
            ]
          : []),
        ...(billing.charges || []).map((charge) => ({
          type: String(charge.type || "other").toLowerCase(),
          description: billingItemLabel(charge),
          amount: Number(charge.amount || 0),
        })),
      ]
    : [];
  const billingItems = showAllBillingItems
    ? allBillingItems
    : hasSavedBillingItems
    ? savedBillingItems.map((item) => ({
        type: String(item.type || "other").toLowerCase(),
        description: billingItemLabel(item),
        amount: Number(item.appliedAmount ?? item.amount ?? 0),
      }))
    : billing
    ? [
        ...(billing.type === "rent" && Number(billing.rentDue ?? billing.monthlyRent) > 0
          ? [{
              type: "room_rent",
              description: "Monthly Rent",
              amount: Number(billing.rentDue ?? billing.monthlyRent),
            }]
          : []),
        ...(billing.charges || []).map((charge) => ({
          type: String(charge.type || "other").toLowerCase(),
          description: String(charge.description || paymentForLabel(charge.type)),
          amount: Number(charge.amount || 0),
        })),
      ]
    : [];
  const typedItems = billingItems.filter(
    (item) => item.type === payment.paymentFor,
  );
  const billedItems =
    isDepositCredit && !showAllBillingItems
      ? [{ description: "Security Deposit credit", amount: Number(payment.amount || 0) }]
    : hasSavedBillingItems
      ? billingItems
      : typedItems.length > 0
        ? typedItems
      : [
          {
            description: paymentDetailsPurpose(receiptPayment),
            amount: Number(payment.amount || 0),
          },
        ];
  const method = isDepositCredit ? "Security Deposit credit" : String(payment.method || "-").replaceAll("_", " ");
  return (
    <div className="payment-receipt-root fixed inset-0 z-[120] overflow-y-auto bg-stone-700 px-3 py-6 sm:px-8">
      <style>{`.payment-receipt-paper {
  width: min(100%, 794px);
  min-height: 1123px;
  box-sizing: border-box;
  margin: 0 auto;
  padding: 34px 46px;
  border: 1px solid #222;
  color: #111;
  background: #fff;
  font-family: Arial, sans-serif;
}

.receipt-rule {
  border-color: #9fb2c7;
}

.receipt-actions {
  font-family: Arial, sans-serif;
}

@media print {
  @page {
    size: A4 portrait;
    margin: 0;
  }

  html,
  body,
  #root {
    width: 100% !important;
    height: auto !important;
    margin: 0 !important;
    padding: 0 !important;
    background: #fff !important;
  }

  body * {
    visibility: hidden !important;
  }

  .payment-receipt-root,
  .payment-receipt-root * {
    visibility: visible !important;
  }

  .payment-receipt-root {
    position: absolute !important;
    inset: 0 !important;
    width: 100% !important;
    height: auto !important;
    min-height: 0 !important;
    margin: 0 !important;
    padding: 0 !important;
    overflow: visible !important;
    background: #fff !important;
  }

  .payment-receipt-paper {
    position: relative !important;
    width: 210mm !important;
    height: 297mm !important;
    min-height: 297mm !important;
    margin: 0 !important;
    padding: 10mm 12mm !important;
    overflow: hidden !important;
    border: 1px solid #222 !important;
    box-shadow: none !important;
  }

  .receipt-actions {
    display: none !important;
  }
}`}</style>
      <article className="payment-receipt-paper shadow-xl">
        <header className="flex items-start justify-between border-b border-slate-700 pb-2">
          <div>
            <h1 className="text-[15px] font-bold leading-tight">JolliBHauz</h1>
            <p className="mt-0.5 text-[8px] font-bold uppercase">
              Payment acknowledgement receipt
            </p>
          </div>
          <h2 className="text-right text-[11px] font-bold uppercase">
            Payment Receipt
          </h2>
        </header>
        <dl className="grid grid-cols-[1fr_auto] gap-x-5 border-b receipt-rule py-1.5 text-[8px]">
          <dt className="font-bold">Receipt No.</dt>
          <dd className="text-right font-bold">
            {payment.invoiceNumber || paymentNumber(payment)}
          </dd>
          <dt className="font-bold">Payment date</dt>
          <dd className="text-right">{paidDate}</dd>
        </dl>
        <div className="grid grid-cols-2 gap-6 py-2 text-[8px]">
          <section>
            <h3 className="font-bold uppercase">Received from</h3>
            <p className="mt-1 text-[10px] font-bold">
              {lease.tenantName || payment.tenantName || "Tenant"}
            </p>
            <p className="mt-0.5">
              {lease.roomName ||
                lease.roomCode ||
                payment.roomName ||
                "Leased room"}
            </p>
          </section>
          <section>
            <h3 className="font-bold uppercase">Coverage period</h3>
            <p className="mt-1 text-[9px]">{coverage}</p>
          </section>
        </div>
        <section className="border-b receipt-rule py-2 text-[8px]">
          <h3 className="mb-1 font-bold uppercase">Billed items</h3>
          {billedItems.map((item, index) => (
            <div
              key={`${item.description}-${index}`}
              className="flex justify-between py-0.5"
            >
              <span>{item.description}</span>
              <strong>{money(item.amount)}</strong>
            </div>
          ))}
          <div className="mt-2 flex items-center justify-between border border-slate-400 bg-slate-100 px-3 py-1.5">
            <span className="text-[8px] font-bold uppercase">
              {showAllBillingItems ? "Total billed" : "Amount received"}
            </span>
            <strong className="text-[14px] font-bold">
              {money(
                showAllBillingItems
                  ? billing?.total ?? payment.amount
                  : payment.amount,
              )}
            </strong>
          </div>
          {showAllBillingItems && (
            <div className="mt-1 flex justify-between text-[8px]">
              <span>Payments applied: {money(billing?.amountPaid || 0)}</span>
              <strong>Balance due: {money(billing?.balance || 0)}</strong>
            </div>
          )}
          {showAllBillingItems && isDepositCredit && (
            <div className="mt-1 flex justify-between text-[8px]">
              <span>Security Deposit credit</span>
              <strong>{money(payment.amount || 0)}</strong>
            </div>
          )}
        </section>
        <div className="grid grid-cols-3 gap-2 py-1.5 text-[7px]">
          <span>Method: {method}</span>
          <span className="text-center">
            Reference: {payment.reference || "—"}
          </span>
          <span className="text-right">Billing balance: {money(balance)}</span>
        </div>
        {payment.notes && (
          <p className="mb-1 text-[7px]">Notes: {payment.notes}</p>
        )}
        <div className="flex items-start justify-between gap-4 border-b border-dashed receipt-rule pb-2 text-[7px] italic text-slate-600">
          <span>
            {payment.status === "void"
              ? "Voided payment record. This copy is retained in the ledger."
              : payment.status === "superseded"
                ? "This payment was replaced by a corrected record."
                : "Approved payment. Keep this receipt as proof of payment."} System-generated; no signature required.
          </span>
          <span className="shrink-0 whitespace-nowrap text-right not-italic">
            09493742595 | Mikesalen29@yahoo.com
          </span>
        </div>
        <div className="receipt-actions mt-4 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded border border-stone-300 px-3 py-1.5 text-xs"
          >
            Close
          </button>
          <button
            onClick={() => window.print()}
            className="rounded bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white"
          >
            Print receipt
          </button>
        </div>
      </article>
    </div>
  );
}

function PaymentDetailsPage({ payment, onBack, onBilling, onReceipt, onEdit }) {
  const depositAmount = depositAmountInBilling(payment);
  const depositStatus = depositStatusInBilling(payment);
  const source = payment.source || "Staff-recorded";
  const isPartialBilling = payment.billingDetails?.status === "partially_paid";
  const status = payment.status === "confirmed"
    ? (isPartialBilling ? "Partial" : "Approved")
    : payment.status === "superseded"
      ? "Superseded"
      : payment.status === "void"
        ? "Voided"
        : String(payment.status || "Unknown").replaceAll("_", " ");
  const method = String(payment.method || "—")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
  const paymentFor = paymentDetailsPurpose(payment);
  const coverage =
    payment.coverageMonth ||
    billingMonth(payment.invoiceNumber, payment.periodStart) ||
    "—";
  return (
    <div className="mx-auto max-w-7xl p-5 sm:p-8">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-stone-500">
            Payment details
          </p>
          <h2 className="mt-1 text-2xl font-semibold">
            {paymentNumber(payment)}
          </h2>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={onBack}
            className="rounded-lg border border-stone-300 bg-white px-4 py-2.5 text-sm text-stone-600 hover:bg-stone-50"
          >
            ← &nbsp; Back to payments
          </button>
          {payment.invoiceId && (
            <button
              onClick={onBilling}
              className="rounded-lg border border-blue-600 px-4 py-2.5 text-sm font-medium text-blue-700 hover:bg-blue-50"
            >
              View billing
            </button>
          )}
          {payment.status === "confirmed" && payment.method !== "security_deposit_credit" && !Number(payment.editLocked) && payment.leaseId && (
            <button type="button" onClick={onEdit} className="rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white">
              Edit payment
            </button>
          )}
          <button
            onClick={onReceipt}
            className="rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800"
          >
            View receipt
          </button>
        </div>
      </div>
      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <section className="rounded-xl border border-stone-200 bg-white p-5 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-stone-500">
            Amount
          </p>
          <p className="mt-1 text-2xl font-semibold">{money(payment.amount)}</p>
          <p className="mt-1 text-sm text-stone-500">
            {fmtDate(payment.paidAt)}
          </p>
        </section>
        <section className="rounded-xl border border-stone-200 bg-white p-5 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-stone-500">
            Status
          </p>
          <p className="mt-1 text-2xl font-semibold">{status}</p>
          <p className="mt-1 whitespace-nowrap text-sm text-stone-500">{source}</p>
        </section>
        <section className="rounded-xl border border-stone-200 bg-white p-5 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-stone-500">
            Tenant
          </p>
          <p className="mt-1 text-lg font-semibold">
            {payment.tenantName || "—"}
          </p>
          <p className="mt-1 text-sm text-stone-500">
            {payment.roomName || payment.roomCode || "—"}
          </p>
        </section>
        <section className="rounded-xl border border-stone-200 bg-white p-5 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-stone-500">
            Billing
          </p>
          <p className="mt-1 text-lg font-semibold">
            {payment.invoiceNumber || "Not linked"}
          </p>
          <p className="mt-1 text-sm text-stone-500">{coverage}</p>
        </section>
      </div>
      <section className="overflow-hidden rounded-xl border border-stone-200 bg-white shadow-sm">
        <dl className="divide-y divide-stone-200">
          {payment.editedAt && (
            <div className="grid gap-2 px-5 py-4 sm:grid-cols-[22rem_1fr]">
              <dt className="font-semibold">Last edited</dt>
              <dd>{fmtDateTime(payment.editedAt, true)}</dd>
            </div>
          )}
          <div className="grid gap-2 px-5 py-4 sm:grid-cols-[22rem_1fr]">
            <dt className="font-semibold">Payment Method</dt>
            <dd>{method}</dd>
          </div>
          <div className="grid gap-2 px-5 py-4 sm:grid-cols-[22rem_1fr]">
            <dt className="font-semibold">Reference Number</dt>
            <dd>{payment.reference || "—"}</dd>
          </div>
          <div className="grid gap-2 px-5 py-4 sm:grid-cols-[22rem_1fr]">
            <dt className="font-semibold">Transaction Hash</dt>
            <dd className="min-w-0 break-all font-mono text-sm">
              {payment.transactionHash || "—"}
            </dd>
          </div>
          {payment.previousTransactionHash && (
            <div className="grid gap-2 px-5 py-4 sm:grid-cols-[22rem_1fr]">
              <dt className="font-semibold">Previous Transaction Hash</dt>
              <dd className="min-w-0 break-all font-mono text-sm">
                {payment.previousTransactionHash}
              </dd>
            </div>
          )}
          <div className="grid gap-2 px-5 py-4 sm:grid-cols-[22rem_1fr]">
            <dt className="font-semibold">Payment For</dt>
            <dd>{paymentFor}</dd>
          </div>
          {Number(depositAmount) > 0 && (
            <div className="grid gap-2 px-5 py-4 sm:grid-cols-[22rem_1fr]">
              <dt className="font-semibold">Security Deposit</dt>
              <dd>
                {precisePesoFormat.format(depositAmount)}
                {payment.status !== "void" && depositStatus && (
                  <span className="ml-2 capitalize text-stone-500">{depositStatus}</span>
                )}
              </dd>
            </div>
          )}
          <div className="grid gap-2 px-5 py-4 sm:grid-cols-[22rem_1fr]">
            <dt className="font-semibold">Notes</dt>
            <dd>{payment.notes || "—"}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}

function LeaseRecordPaymentPage({
  lease,
  invoice,
  setInvoice,
  paymentAmount,
  setPaymentAmount,
  paymentMethod,
  setPaymentMethod,
  paidDate,
  setPaidDate,
  paymentFor,
  setPaymentFor,
  paymentCoverageMonth,
  setPaymentCoverageMonth,
  onSubmit,
  onCancel,
  error,
}) {
  const referenceRequired = paymentRequiresReference(paymentMethod);
  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-stone-500">
            Payment management
          </p>
          <h2 className="mt-1 text-2xl font-semibold">Record Payment</h2>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg border border-stone-300 bg-white px-4 py-2.5 text-sm text-stone-600 hover:bg-stone-50"
        >
          ← &nbsp; Back to lease
        </button>
      </div>
      <form
        onSubmit={onSubmit}
        className="overflow-hidden rounded-xl border border-stone-200 bg-white"
      >
        <section className="border-b p-5 sm:p-7">
          <h3 className="mb-5 text-xl font-semibold">Payment Allocation</h3>
          <div className="grid gap-5">
            <label className="text-sm font-medium">
              Lease
              <input
                readOnly
                value={`${lease.tenantName} — ${lease.roomName || lease.roomCode || ""} — ${lease.leaseNumber || ""}`}
                className="mt-1.5 w-full rounded-lg border bg-stone-50 px-4 py-3 font-normal"
              />
            </label>
            <label className="text-sm font-medium">
              Apply to Billing
              <select
                name="invoiceId"
                value={invoice?.id || ""}
                onChange={(e) => {
                  const item = lease.billings?.find(
                    (x) => String(x.id) === e.target.value,
                  );
                  setInvoice(item || null);
                  setPaymentAmount(item ? String(item.balance) : "");
                  if (item) {
                    setPaymentFor(
                      item.type === "rent" ? "room_rent" : "billing",
                    );
                    setPaymentCoverageMonth(
                      billingMonth(item.invoiceNumber, item.periodStart) || paymentCoverageMonth,
                    );
                  }
                }}
                className="mt-1.5 w-full rounded-lg border bg-white px-4 py-3 font-normal"
              >
                <option value="">Not linked to a billing</option>
                {lease.billings
                  ?.filter((item) => Number(item.balance) > 0)
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.invoiceNumber} · balance {money(item.balance)}
                    </option>
                  ))}
              </select>
              <span className="mt-1 block text-xs font-normal text-stone-500">
                Link rent and utility payments to an open billing whenever
                possible.
              </span>
            </label>
          </div>
        </section>
        <section className="border-b p-5 sm:p-7">
          <h3 className="mb-5 text-xl font-semibold">Payment Details</h3>
          {error && (
            <p className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">
              {error}
            </p>
          )}
          <div className="grid gap-5 sm:grid-cols-2">
            <label className="text-sm font-medium">
              Payment For *
              <select
                name="paymentFor"
                required
                value={paymentFor}
                onChange={(e) => setPaymentFor(e.target.value)}
                className="mt-1.5 w-full rounded-lg border bg-white px-4 py-3 font-normal"
              >
                <option value="billing">Billing</option>
                <option value="room_rent">Room Rent</option>
                <option value="wifi">WiFi</option>
                <option value="water">Water</option>
                <option value="electric">Electricity</option>
                <option value="security_deposit">Security Deposit</option>
                <option value="other">Other</option>
              </select>
            </label>
            <label className="text-sm font-medium">
              Description
              <input
                name="description"
                required={paymentFor === "other"}
                defaultValue={invoice?.type === "rent" ? "Room rent" : ""}
                placeholder={
                  paymentFor === "other"
                    ? "Required for other payments"
                    : "Optional description"
                }
                className="mt-1.5 w-full rounded-lg border px-4 py-3 font-normal"
              />
            </label>
            <label className="text-sm font-medium">
              Amount *
              <div className="mt-1.5 flex overflow-hidden rounded-lg border">
                <span className="grid w-11 shrink-0 place-items-center border-r text-stone-500">
                  ₱
                </span>
                <input
                  required
                  type="number"
                  min="0.01"
                  step="0.01"
                  max={invoice?.balance || undefined}
                  value={paymentAmount}
                  onChange={(e) => setPaymentAmount(e.target.value)}
                  className="min-w-0 flex-1 px-3 py-3 font-normal outline-none"
                />
              </div>
            </label>
            <label className="text-sm font-medium">
              Payment Date *
              <input
                required
                type="date"
                value={paidDate}
                onChange={(e) => setPaidDate(e.target.value)}
                className="mt-1.5 w-full rounded-lg border px-4 py-3 font-normal"
              />
            </label>
            <label className="text-sm font-medium">
              Covered Month *
              <input
                name="coverageMonth"
                type="month"
                required
                value={paymentCoverageMonth}
                onChange={(e) => setPaymentCoverageMonth(e.target.value)}
                className="mt-1.5 w-full rounded-lg border px-4 py-3 font-normal"
              />
            </label>
            <label className="text-sm font-medium">
              Payment Method *
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                className="mt-1.5 w-full rounded-lg border bg-white px-4 py-3 font-normal"
              >
                <option value="cash">Cash</option>
                <option value="bank_transfer">Bank Transfer</option>
                <option value="gcash">GCash</option>
                <option value="maya">Maya</option>
                <option value="cheque">Cheque</option>
                <option value="direct_to_owner">Direct to Owner</option>
                <option value="other">Other</option>
              </select>
            </label>
            <label className="text-sm font-medium">
              Recorded by
              <PaymentRecorder />
            </label>
            <label className="text-sm font-medium sm:col-span-2">
              Reference Number{referenceRequired && " *"}
              <input
                name="reference"
                required={referenceRequired}
                maxLength={200}
                className="mt-1.5 w-full rounded-lg border px-4 py-3 font-normal"
              />
            </label>
          </div>
        </section>
        <section className="border-b p-5 sm:p-7">
          <label className="block text-sm font-medium">
            Notes
            <textarea
              name="notes"
              rows="4"
              className="mt-1.5 w-full rounded-lg border p-3 font-normal"
            />
          </label>
        </section>
        <div className="flex flex-wrap justify-end gap-3 bg-stone-50 p-5 sm:p-6">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border px-4 py-2.5"
          >
            Cancel
          </button>
          <button
            disabled={!paymentAmount}
            className="rounded-lg bg-blue-700 px-5 py-2.5 font-semibold text-white disabled:opacity-50"
          >
            ▣ &nbsp; Record Payment
          </button>
        </div>
      </form>
    </>
  );
}
function LeasePage() {
  const { confirm, counts } = useAdminInteractions();
  const [navigate, goBack] = useAdminNavigation();
  const location = useLocation();
  const returnToPayments =
    new URLSearchParams(location.search).get("from") === "payments";
  const leaseReturnParams = new URLSearchParams(location.search);
  const returnToRoom = leaseReturnParams.get("from") === "room" && Boolean(leaseReturnParams.get("roomId"));
  const returnRoomId = leaseReturnParams.get("roomId");
  const [invoiceLoading, setInvoiceLoading] = useState(false);
  const [{ activeTab, query, pageSize, page, paymentQuery, paymentPage, paymentPageSize }, setList, changeListSection] = useAdminListHistory("leases", {
    activeTab: "active",
    query: "",
    pageSize: 10,
    page: 0,
    paymentQuery: "",
    paymentPage: 0,
    paymentPageSize: 10,
  });
  const setQuery = (value) => setList("query", value);
  const setPage = (value) => setList("page", value);
  const setPageSize = (value) => setList("pageSize", value);
  const setPaymentQuery = (value) => setList("paymentQuery", value);
  const setPaymentPage = (value) => setList("paymentPage", value);
  const setPaymentPageSize = (value) => setList("paymentPageSize", value);
  const [invoicePreview, setInvoicePreview] = useAdminOverlay("lease-invoice");
  const [receiptPayment, setReceiptPayment] = useAdminOverlay("lease-receipt");
  const [rows, setRows] = useState([]),
    [tenants, setTenants] = useState([]),
    [rooms, setRooms] = useState([]),
    [view, setView] = useState("list"),
    [lease, setLease] = useState(null),
    [menuId, setMenuId] = useState(null),
    [menuPosition, setMenuPosition] = useState(null),
    [actionRefs] = useState(() => new Map()),
    [modal, setModal] = useState(""),
    [restoreTarget, setRestoreTarget] = useState(null),
    [invoice, setInvoice] = useState(null),
    [paymentAmount, setPaymentAmount] = useState(""),
    [paymentMethod, setPaymentMethod] = useState("cash"),
    [paidDate, setPaidDate] = useState(new Date().toISOString().slice(0, 10)),
    [paymentFor, setPaymentFor] = useState("room_rent"),
    [paymentCoverageMonth, setPaymentCoverageMonth] = useState(
      new Date().toISOString().slice(0, 7),
    );
  const [error, setError] = useAdminSectionMessage(
    `${activeTab}:${view === "form" ? "create" : ""}:${modal}`,
  );
  async function load(signal) {
    setError("");
    try {
      const data = await api("/api/admin/leases", { signal });
      if (!signal?.aborted) setRows(data);
    } catch (err) {
      if (!signal?.aborted) setError(err.message);
    }
  }
  async function openPaymentReceipt(payment) {
    let billingDetails = null;
    if (payment.invoiceId) {
      try {
        billingDetails = await api(
          `/api/admin/leases/${lease.id}/billings/${payment.invoiceId}`,
        );
      } catch (err) {
        setError(err.message);
      }
    }
    setReceiptPayment({ ...payment, billingDetails });
  }
  async function loadLeaseLookups() {
    const [tenantResult, roomResult] = await Promise.allSettled([
      api("/api/admin/lookups/tenants"),
      api("/api/admin/lookups/rooms"),
    ]);
    if (tenantResult.status === "fulfilled") setTenants(tenantResult.value);
    if (roomResult.status === "fulfilled") setRooms(roomResult.value);
    const failed = [tenantResult, roomResult].find(
      (result) => result.status === "rejected",
    );
    if (failed)
      throw new Error(
        `Could not load tenant and room options: ${failed.reason?.message || "request failed"}`,
      );
  }
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [counts.leases]);
  useEffect(() => setMenuId(null), [location.key]);
  useEffect(() => {
    const params = new URLSearchParams(location.search),
      leaseId = params.get("lease"),
      mode = params.get("view");
    if (params.get("create") === "1") {
      setLease(null);
      setView("form");
      loadLeaseLookups().catch((err) => setError(err.message));
      return;
    }
    if (!leaseId || !["detail", "edit", "payment"].includes(mode)) {
      setView("list");
      setLease(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        let selected = rows.find((item) => String(item.id) === String(leaseId));
        if (!selected) {
          const currentRows = await api("/api/admin/leases");
          if (cancelled) return;
          setRows(currentRows);
          selected = currentRows.find(
            (item) => String(item.id) === String(leaseId),
          );
        }
        if (!selected) selected = await api(`/api/admin/leases?leaseId=${encodeURIComponent(leaseId)}`);
        // Open the requested section from the already-authorized list record immediately.
        if (!cancelled) {
          setLease(selected);
          setView(mode);
          setError("");
        }
        if (selected.applicationUnread) {
          api(`/api/admin/leases/${encodeURIComponent(leaseId)}/viewed`, { method: "PUT" })
            .then(() => setRows((previous) => previous.map((row) =>
              row.id === selected.id ? { ...row, applicationUnread: false } : row,
            )))
            .catch(() => {});
        }
        if (mode === "edit") loadLeaseLookups().catch(() => {});
        // Enrich the selected row with contact, billing, and payment details when available.
        try {
          // Load details through the collection route. The admin list and this
          // detail lookup then share the same authorized endpoint; the
          // path-variable GET was returning 403 in the local workspace.
          const details = await api(
            `/api/admin/leases?leaseId=${encodeURIComponent(leaseId)}`,
          );
          if (!cancelled) {
            setLease(details);
            setError("");
          }
        } catch (_detailError) {
          // Keep the page open with its list data instead of redirecting or clearing the record.
        }
      } catch (err) {
        if (!cancelled) {
          setView("list");
          setLease(null);
          setError(err.message);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [location.search]);
  useEffect(() => {
    if (menuId === null) return;
    const outside = (e) => {
      if (!e.target.closest("[data-lease-actions]")) setMenuId(null);
    };
    const close = () => setMenuId(null);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [menuId]);
  const filtered = rows.filter(
    (row) =>
      (activeTab === "active"
        ? row.status === "active"
        : row.status !== "active") &&
      JSON.stringify(row).toLowerCase().includes(query.toLowerCase()),
  );
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize)),
    visible = filtered.slice(page * pageSize, (page + 1) * pageSize);
  const filteredPayments = (lease?.payments || []).filter((item) =>
    `${paymentNumber(item)} ${item.invoiceNumber || ""} ${item.description || ""} ${item.method || ""} ${item.source || ""}`
      .toLowerCase()
      .includes(paymentQuery.toLowerCase()),
  );
  const paymentPageCount = Math.max(
      1,
      Math.ceil(filteredPayments.length / paymentPageSize),
    ),
    visiblePayments = filteredPayments.slice(
      paymentPage * paymentPageSize,
      (paymentPage + 1) * paymentPageSize,
    );
  useEffect(() => {
    if (view === "payment" && lease && !invoice) {
      const first = lease.billings?.find((item) => Number(item.balance) > 0);
      if (first) {
        setInvoice(first);
        setPaymentAmount(String(first.balance));
        setPaymentFor(first.type === "rent" ? "room_rent" : "other");
        setPaymentCoverageMonth(
          billingMonth(first.invoiceNumber, first.periodStart) || paymentCoverageMonth,
        );
      }
    }
  }, [view, lease, invoice]);
  useEffect(() => {
    if (lease?.payments && paymentPage > paymentPageCount - 1)
      setPaymentPage(paymentPageCount - 1);
  }, [lease?.payments, paymentPage, paymentPageCount]);
  function toggleMenu(row) {
    if (menuId === row.id) {
      setMenuId(null);
      return;
    }
    const button = actionRefs.get(row.id);
    if (!button) return;
    const rect = button.getBoundingClientRect(),
      height = 132;
    const top =
      window.innerHeight - rect.bottom < height + 12
        ? Math.max(8, rect.top - height - 6)
        : rect.bottom + 6;
    const left = Math.max(
      8,
      Math.min(rect.right - 150, window.innerWidth - 158),
    );
    setMenuPosition({ top, left });
    setMenuId(row.id);
  }
  function openLease(row, mode = "detail") {
    setError("");
    setMenuId(null);
    navigate(
      `/admin/leases?lease=${encodeURIComponent(row.id)}&view=${mode === "edit" ? "edit" : "detail"}`,
    );
  }
  function beginEdit() {
    if (lease?.status === "active") openLease(lease, "edit");
  }
  async function deleteLease(row) {
    if (!(await confirm({
      title: `Delete lease ${row.leaseNumber}?`,
      message: row.status === "active"
        ? "This ends the lease and releases its room. Unpaid billings without payment history move to Deleted Billings. Partially paid billings must have their payments voided first."
        : "This removes the ended lease from the list while retaining its billing and payment history. Partially paid billings must have their payments voided first.",
      confirmLabel: "Delete lease",
      warning: true,
    }))) return;
    try {
      await api(`/api/admin/leases/${row.id}`, { method: "DELETE" });
      setMenuId(null);
      await load();
    } catch (err) {
      setError(err.message);
    }
  }
  async function restoreLease(row, data) {
    if (!(await confirm({
      title: `Restore lease ${row.leaseNumber}?`,
      message: `Save the edited tenant, room, dates, status, and payment terms for this lease? ${data.status === "active" ? "The room will be occupied and archived unpaid billings will be restored." : "The lease will remain ended."}`,
      confirmLabel: "Confirm restore",
    }))) return;
    setError("");
    try {
      await api(`/api/admin/leases/${row.id}/restore`, { method: "POST", body: JSON.stringify(data) });
      setRestoreTarget(null);
      setMenuId(null);
      await load();
      if (lease?.id === row.id) {
        setLease(await api(`/api/admin/leases?leaseId=${encodeURIComponent(row.id)}`));
      }
    } catch (err) {
      setError(err.message);
    }
  }
  async function openRestore(row) {
    setMenuId(null);
    setError("");
    try {
      const [details] = await Promise.all([
        api(`/api/admin/leases?leaseId=${encodeURIComponent(row.id)}`),
        loadLeaseLookups(),
      ]);
      setRestoreTarget(details);
    } catch (err) { setError(err.message); }
  }
  async function saveLease(data) {
    const editing = view === "edit" && lease;
    if (!(await confirm({
      title: editing ? "Save lease changes?" : "Create lease?",
      confirmLabel: editing ? "Save changes" : "Create lease",
    }))) return;
    setError("");
    try {
      if (editing) {
        await api(`/api/admin/leases/${lease.id}`, {
          method: "PUT",
          body: JSON.stringify(data),
        });
        await load();
        goBack("/admin/leases");
      } else {
        await api("/api/admin/leases", {
          method: "POST",
          body: JSON.stringify(data),
        });
        await load();
        goBack("/admin/leases");
      }
    } catch (err) {
      setError(err.message);
    }
  }
  async function refreshLease() {
    if (lease)
      setLease(
        await api(`/api/admin/leases?leaseId=${encodeURIComponent(lease.id)}`),
      );
    await load();
  }
  function createBilling() {
    if (!lease) return;
    setError("");
    navigate(
      `/admin/billings?create=1&leaseId=${encodeURIComponent(lease.id)}&from=lease`,
    );
  }
  async function showInvoice(item) {
    if (!lease) return;
    setInvoiceLoading(true);
    setError("");
    try {
      const details = await api(
        `/api/admin/leases/${lease.id}/billings/${item.id}`,
      );
      setInvoicePreview({ ...item, ...details });
    } catch (err) {
      setError(err.message);
    } finally {
      setInvoiceLoading(false);
    }
  }
  async function recordPayment(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (!(await confirm({
      title: `Record payment of ${precisePesoFormat.format(paymentAmount)}?`,
      confirmLabel: "Record payment",
    }))) return;
    try {
      await api(`/api/admin/leases/${lease.id}/payments`, {
        method: "POST",
        body: JSON.stringify({
          invoiceId: invoice?.id ? Number(invoice.id) : null,
          amount: Number(paymentAmount),
          paymentMethod,
          paymentDate: paidDate,
          paidDate,
          externalReference: String(form.get("reference") || "").trim() || null,
          paymentFor: form.get("paymentFor") || "billing",
          description: form.get("description") || null,
          coverageMonth: form.get("coverageMonth")
            ? `${form.get("coverageMonth")}-01`
            : null,
          notes: form.get("notes") || null,
        }),
      });
      setInvoice(null);
      setPaymentAmount("");
      goBack(
        `/admin/leases?lease=${encodeURIComponent(lease.id)}&view=detail`,
      );
      await refreshLease();
    } catch (err) {
      setError(err.message);
    }
  }
  function startPayment() {
    const first = lease?.billings?.find((item) => Number(item.balance) > 0);
    setInvoice(first || null);
    setPaymentAmount(first ? String(first.balance) : "");
    setPaymentFor(first?.type === "rent" ? "room_rent" : "other");
    setPaymentCoverageMonth(
      billingMonth(first?.invoiceNumber, first?.periodStart) || new Date().toISOString().slice(0, 7),
    );
    setPaidDate(new Date().toISOString().slice(0, 10));
    setError("");
    navigate(
      `/admin/leases?lease=${encodeURIComponent(lease.id)}&view=payment`,
    );
  }
  const backButton = (
    <button
      type="button"
      onClick={() => {
        goBack(returnToPayments ? "/admin/payments" : returnToRoom
          ? `/admin/rooms?room=${encodeURIComponent(returnRoomId)}&view=details` : "/admin/leases");
        setError("");
      }}
      className="rounded-lg border border-stone-300 bg-white px-4 py-2.5 text-sm text-stone-600 hover:bg-stone-50"
    >
      ← &nbsp; {returnToPayments ? "Back to payments" : returnToRoom ? "Back to room" : "Back to leases"}
    </button>
  );
  return (
    <AdminFrame title="Leases">
      <div className="mx-auto max-w-7xl p-5 sm:p-8">
        {error && (
          <p className="mb-4 rounded-xl bg-red-50 p-4 text-sm text-red-700">
            {error}
          </p>
        )}
        {view === "payment" && lease ? (
          <LeaseRecordPaymentPage
            lease={lease}
            invoice={invoice}
            setInvoice={setInvoice}
            paymentAmount={paymentAmount}
            setPaymentAmount={setPaymentAmount}
            paymentMethod={paymentMethod}
            setPaymentMethod={setPaymentMethod}
            paymentFor={paymentFor}
            setPaymentFor={setPaymentFor}
            paymentCoverageMonth={paymentCoverageMonth}
            setPaymentCoverageMonth={setPaymentCoverageMonth}
            paidDate={paidDate}
            setPaidDate={setPaidDate}
            onSubmit={recordPayment}
            onCancel={() =>
              goBack(
                "/admin/leases?lease=" +
                  encodeURIComponent(lease.id) +
                  "&view=detail",
              )
            }
            error={error}
          />
        ) : view === "form" || view === "edit" ? (
          <>
            <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-stone-500">
                  Lease management
                </p>
                <h2 className="mt-1 text-2xl font-semibold">
                  {view === "edit" ? "Edit Lease" : "Add Lease"}
                </h2>
              </div>
              {backButton}
            </div>
            <LeaseEditor
              lease={view === "edit" ? lease : null}
              tenants={tenants}
              rooms={rooms}
              onCancel={() =>
                view === "edit"
                  ? goBack(
                      `/admin/leases?lease=${encodeURIComponent(lease.id)}&view=detail`,
                    )
                  : goBack("/admin/leases")
              }
              onSave={saveLease}
            />
          </>
        ) : view === "detail" && lease ? (
          <>
            <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-stone-500">
                  Lease details
                </p>
                <h2 className="mt-1 flex items-center gap-3 text-2xl font-semibold">
                  {lease.leaseNumber}
                  <span
                    className={`rounded-full px-2.5 py-1 text-xs capitalize ${lease.status === "active" ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-600"}`}
                  >
                    {lease.status === "terminated" ? "Cancelled" : lease.status}
                  </span>
                </h2>
              </div>
              <div className="flex gap-2">
                {backButton}
                {!lease.tenantDeleted && lease.status === "active" && <button
                  onClick={beginEdit}
                  className="rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white"
                >
                  ✎ &nbsp; Edit lease
                </button>}
                {!lease.tenantDeleted && ["ended", "terminated"].includes(lease.status) &&
                  <button onClick={() => openRestore(lease)}
                    className="rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white">Restore lease</button>}
              </div>
            </div>
            <div className="grid gap-4 lg:grid-cols-[1.2fr_0.8fr]">
              <section className="rounded-xl border border-stone-200 bg-white">
                <div className="border-b p-5">
                  <div className="flex justify-between">
                    <div>
                      <p className="text-xs uppercase tracking-wide text-stone-500">
                        Lease number
                      </p>
                      <h3 className="mt-1 text-xl font-semibold">
                        {lease.leaseNumber}
                      </h3>
                    </div>
                    <div className="text-right">
                      <p className="text-xs text-stone-500">Tenancy</p>
                      <p className="font-medium">{tenancyMonthLabel(lease)}</p>
                    </div>
                  </div>
                </div>
                <div className="grid gap-5 p-5 sm:grid-cols-2">
                  {[
                    ["Room", lease.roomName || lease.roomCode],
                    [
                      "Lease Period",
                      `${fmtDate(lease.startDate)} – ${lease.endDate ? fmtDate(lease.endDate) : "Open-ended"}`,
                    ],
                    ["Monthly Rent", money(lease.monthlyRent)],
                    ["Security Deposit", money(lease.securityDeposit || 0)],
                    [
                      "Move-in total",
                      money(
                        Number(lease.monthlyRent || 0) +
                          Number(lease.securityDeposit || 0),
                      ),
                    ],
                    [
                      "Monthly Due Date",
                      `Every ${lease.monthlyDueDay || 1}${Number(lease.monthlyDueDay) === 1 ? "st" : Number(lease.monthlyDueDay) === 2 ? "nd" : Number(lease.monthlyDueDay) === 3 ? "rd" : "th"} (move-in anniversary)`,
                    ],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <p className="text-sm text-stone-500">{label}</p>
                      {label === "Room" ? (
                        <button
                          onClick={() =>
                            navigate(
                              `/admin/rooms?room=${encodeURIComponent(lease.roomId)}&view=details&from=lease&leaseId=${encodeURIComponent(lease.id)}`,
                            )
                          }
                          className="mt-1 text-left font-medium text-blue-700 hover:underline"
                        >
                          {value}
                        </button>
                      ) : (
                        <p className="mt-1 font-medium">{value}</p>
                      )}
                    </div>
                  ))}
                </div>
              </section>
              <section className="overflow-hidden rounded-xl border border-stone-200 bg-white">
                <div className="flex items-center justify-between border-b p-5">
                  <div>
                    <h3 className="font-semibold">Tenant</h3>
                    <p className="mt-1 text-sm text-stone-500">
                      Tenant assigned to this lease.
                    </p>
                  </div>
                  <button
                    onClick={() =>
                      navigate(
                        `/admin/tenants?tenant=${encodeURIComponent(lease.tenantId)}&from=lease&leaseId=${encodeURIComponent(lease.id)}`,
                      )
                    }
                    className="rounded-lg border border-blue-600 px-3 py-2 text-sm text-blue-700"
                  >
                    View profile
                  </button>
                </div>
                <div className="p-5">
                  <div className="flex items-center gap-4">
                    <span className="grid size-12 place-items-center rounded-full border bg-sky-50 text-xl text-blue-700">
                      {lease.tenantName?.[0]}
                    </span>
                    <div>
                      <p className="font-semibold text-blue-700">
                        {lease.tenantName}
                      </p>
                      <p className="text-sm text-stone-500">Active Tenant</p>
                    </div>
                  </div>
                  <dl className="mt-5 space-y-3 text-sm">
                    <div>
                      <dt className="text-stone-500">Email</dt>
                      <dd>{lease.tenantEmail || "—"}</dd>
                    </div>
                    <div>
                      <dt className="text-stone-500">Phone</dt>
                      <dd>{lease.tenantPhone || "—"}</dd>
                    </div>
                    <div>
                      <dt className="text-stone-500">Address</dt>
                      <dd>{lease.tenantAddress || "—"}</dd>
                    </div>
                  </dl>
                </div>
              </section>
            </div>
            <div className="mt-4 grid gap-4 lg:grid-cols-[0.8fr_1.2fr]">
              <section className="overflow-hidden rounded-xl border border-stone-200 bg-white">
                <h3 className="border-b p-5 font-semibold">
                  Submitted Documents
                </h3>
                <p className="p-5 text-sm text-stone-500">
                  No submitted documents are available.
                </p>
              </section>
              <section className="overflow-hidden rounded-xl border border-stone-200 bg-white">
                <div className="border-b p-5">
                  <h3 className="font-semibold">Billing Summary</h3>
                  <p className="mt-1 text-sm text-stone-500">
                    Billings issued for this lease.
                  </p>
                </div>
                <div className="flex gap-8 p-5">
                  <div>
                    <p className="text-sm text-stone-500">Total billings</p>
                    <p className="text-xl font-semibold">
                      {lease.billings?.length || 0}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-stone-500">
                      Approved collections
                    </p>
                    <p className="text-xl font-semibold">
                      {money(
                        (lease.payments || [])
                          .filter((p) => p.status === "confirmed")
                          .reduce((sum, p) => sum + Number(p.amount || 0), 0),
                      )}
                    </p>
                  </div>
                </div>
              </section>
            </div>
            <section className="mt-4 overflow-hidden rounded-xl border border-stone-200 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b p-5">
                <div>
                  <h3 className="font-semibold">Billing History</h3>
                  <p className="mt-1 text-sm text-stone-500">
                    All billings and balances for this lease.
                  </p>
                </div>
                {lease.status === "active" && !lease.isDeleted && (
                  <button
                    onClick={createBilling}
                    className="rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white"
                  >
                    <Plus className="mr-2 inline" size={15} />
                    Create Billing
                  </button>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[850px] text-left text-sm">
                  <thead className="border-b bg-stone-50 text-xs uppercase text-stone-500">
                    <tr>
                      {[
                        "Billing ID",
                        "Coverage",
                        "Due Date",
                        "Total",
                        "Balance",
                        "Status",
                        "Invoice",
                      ].map((x) => (
                        <th key={x} className="px-4 py-3">
                          {x}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {lease.billings?.map((item) => (
                      <tr key={item.id}>
                        <td className="px-4 py-3 text-blue-700">
                          {item.invoiceNumber}
                        </td>
                        <td className="px-4 py-3">
                          {item.periodStart
                            ? `${fmtDate(item.periodStart)} – ${fmtDate(item.periodEnd)}`
                            : "—"}
                        </td>
                        <td className="px-4 py-3">{fmtDate(item.dueDate)}</td>
                        <td className="px-4 py-3">{money(item.total)}</td>
                        <td className="px-4 py-3 font-medium">
                          {money(item.balance)}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`rounded-full px-2 py-1 text-xs capitalize ${item.status === "paid" ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-600"}`}
                          >
                            {item.status}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <button
                            onClick={() => showInvoice(item)}
                            disabled={invoiceLoading}
                            className="rounded border border-blue-600 px-3 py-1.5 text-blue-700 disabled:opacity-50"
                          >
                            {invoiceLoading ? "Loading…" : "View invoice"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!lease.billings?.length && (
                  <p className="p-6 text-center text-sm text-stone-500">
                    No billings issued for this lease.
                  </p>
                )}
              </div>
            </section>
            <section className="mt-4 overflow-hidden rounded-xl border border-stone-200 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b p-5">
                <div>
                  <h3 className="font-semibold">Payment History</h3>
                  <p className="mt-1 text-sm text-stone-500">
                    All payment submissions and recorded payments for this
                    lease.
                  </p>
                </div>
                {lease.status === "active" && !lease.isDeleted && (
                <button
                  onClick={startPayment}
                  className="rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white"
                >
                  ▣ &nbsp; Record Payment
                </button>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b p-3">
                <label className="flex items-center gap-2 text-sm text-stone-500">
                  Show
                  <select
                    value={paymentPageSize}
                    onChange={(e) => {
                      setPaymentPageSize(Number(e.target.value));
                      setPaymentPage(0);
                    }}
                    className="rounded border px-2 py-1.5"
                  >
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                  </select>
                </label>
                <input
                  value={paymentQuery}
                  onChange={(e) => {
                    setPaymentQuery(e.target.value);
                    setPaymentPage(0);
                  }}
                  placeholder="Search payments..."
                  className="w-full rounded-lg border px-3 py-2 text-sm sm:w-64"
                />
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[1120px] text-left text-sm">
                  <thead className="border-b bg-stone-50 text-xs uppercase text-stone-500">
                    <tr>
                      {[
                        "Payment ID",
                        "Source",
                        "Billing",
                        "Coverage",
                        "Paid Date",
                        "Method",
                        "Amount",
                        "Status",
                        "Receipt",
                      ].map((x) => (
                        <th key={x} className="px-4 py-3">
                          {x}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {visiblePayments.map((item) => (
                      <tr key={item.id}>
                        <td className="px-4 py-3 font-medium">
                          {paymentNumber(item)}
                        </td>
                        <td className="px-4 py-3">
                          <span className="rounded bg-stone-100 px-2 py-1 text-xs">
                            <span className="whitespace-nowrap">
                              {item.source || "Staff-recorded"}
                            </span>
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          {item.invoiceNumber ? (
                            <button
                              onClick={() => {
                                const billing = lease.billings?.find(
                                  (b) =>
                                    String(b.id) === String(item.invoiceId),
                                );
                                if (billing) showInvoice(billing);
                              }}
                              className="text-left text-blue-700 hover:underline"
                            >
                              {item.invoiceNumber}
                            </button>
                          ) : (
                            <span className="text-stone-500">Not linked</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {item.periodStart
                            ? `${fmtDate(item.periodStart)} - ${fmtDate(item.periodEnd)}`
                            : item.coverageMonth
                              ? new Date(
                                  `${item.coverageMonth}T00:00:00`,
                                ).toLocaleDateString("en-US", {
                                  month: "long",
                                  year: "numeric",
                                })
                              : "—"}
                        </td>
                        <td className="px-4 py-3">{fmtDate(item.paidAt)}</td>
                        <td className="px-4 py-3 capitalize">
                          {String(item.method || "").replaceAll("_", " ")}
                        </td>
                        <td className="px-4 py-3 font-semibold">
                          {money(item.amount)}
                        </td>
                        <td className="px-4 py-3">
                          <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs capitalize text-emerald-700">
                            {item.status === "confirmed"
                              ? "Approved"
                              : item.status}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <button
                            onClick={() => openPaymentReceipt(item)}
                            className="whitespace-nowrap rounded border border-blue-600 px-3 py-1.5 text-blue-700"
                          >
                            ▤ &nbsp; View receipt
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!visiblePayments.length && (
                  <p className="p-6 text-center text-sm text-stone-500">
                    {paymentQuery
                      ? "No payments match your search."
                      : "No payments recorded for this lease."}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-sm text-stone-500">
                <span>
                  Showing{" "}
                  {filteredPayments.length
                    ? paymentPage * paymentPageSize + 1
                    : 0}{" "}
                  to{" "}
                  {Math.min(
                    (paymentPage + 1) * paymentPageSize,
                    filteredPayments.length,
                  )}{" "}
                  of {filteredPayments.length} entries
                </span>
                <div className="flex items-center gap-2">
                  <button
                    disabled={paymentPage === 0}
                    onClick={() => changeListSection({ paymentPage: paymentPage - 1 })}
                    className="rounded border px-3 py-1.5 disabled:opacity-40"
                  >
                    ‹
                  </button>
                  <span>
                    {paymentPage + 1} / {paymentPageCount}
                  </span>
                  <button
                    disabled={paymentPage + 1 >= paymentPageCount}
                    onClick={() => changeListSection({ paymentPage: paymentPage + 1 })}
                    className="rounded border px-3 py-1.5 disabled:opacity-40"
                  >
                    ›
                  </button>
                </div>
              </div>
            </section>
          </>
        ) : view === "form" ? null : (
          <>
            <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl font-semibold">Leases</h2>
                <p className="mt-1 text-sm text-stone-500">
                  Active and ended tenant agreements.
                </p>
              </div>
              <button
                onClick={() => {
                  setError("");
                  navigate("/admin/leases?create=1");
                }}
                className="rounded-lg bg-blue-700 px-4 py-3 text-sm font-semibold text-white"
              >
                <Plus className="mr-2 inline" size={16} />
                Add Lease
              </button>
            </div>
            <div className="overflow-hidden rounded-xl border border-stone-200 bg-white">
              <div className="flex gap-1 border-b px-3 pt-3">
                <button
                  onClick={() => activeTab !== "active" && changeListSection({ activeTab: "active", page: 0 })}
                  className={`rounded-t-lg px-4 py-3 text-sm ${activeTab === "active" ? "border border-b-white bg-white font-medium text-blue-700" : "border border-transparent text-stone-500 hover:text-stone-700"}`}
                >
                  Active leases{" "}
                  <span className="rounded bg-blue-50 px-2 py-1 text-xs text-blue-700">
                    {rows.filter((item) => item.status === "active").length}
                  </span>
                </button>
                <button
                  onClick={() => activeTab !== "ended" && changeListSection({ activeTab: "ended", page: 0 })}
                  className={`rounded-t-lg px-4 py-3 text-sm ${activeTab === "ended" ? "border border-b-white bg-white font-medium text-blue-700" : "border border-transparent text-stone-500 hover:text-stone-700"}`}
                >
                  Ended leases{" "}
                  <span className="rounded bg-stone-100 px-2 py-1 text-xs text-stone-600">
                    {rows.filter((item) => item.status !== "active").length}
                  </span>
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-start gap-3 p-3">
                <label className="order-2 flex items-center gap-2 text-sm text-stone-500">
                  Show{" "}
                  <select
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setPage(0);
                    }}
                    className="rounded border px-2 py-1.5"
                  >
                    <option>10</option>
                    <option>25</option>
                    <option>50</option>
                  </select>
                </label>
                <div className="order-1 rounded border px-3 py-2">
                  <Search size={15} className="mr-2 inline text-stone-400" />
                  <input
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setPage(0);
                    }}
                    placeholder="Search leases…"
                    className="text-sm outline-none"
                  />
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className={`w-full table-fixed text-left text-sm [&_td]:break-words [&_th]:break-words ${activeTab === "ended" ? "min-w-[1220px]" : "min-w-[1120px]"}`}>
                  <colgroup>
                    {(activeTab === "ended"
                      ? [10, 10, 16, 10, 16, 9, 8, 10, 11]
                      : [11, 11, 18, 12, 18, 10, 9, 11]
                    ).map((width, index) => (
                      <col key={index} style={{ width: `${width}%` }} />
                    ))}
                  </colgroup>
                  <thead className="border-b bg-stone-50 text-xs uppercase text-stone-500">
                    <tr>
                      {[
                        "Tenant",
                        "Lease",
                        "Room",
                        "Move-in date",
                        "Lease period",
                        "Tenancy month",
                        "Monthly rent",
                        ...(activeTab === "ended" ? ["Status"] : []),
                        "Actions",
                      ].map((x) => (
                        <th key={x} className={`px-4 py-3 ${x === "Actions" ? "text-center" : ""}`}>
                          {x}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {visible.map((row) => (
                      <tr key={row.id} className="hover:bg-stone-50">
                        <td className="px-4 py-4">
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() =>
                                navigate(
                                  `/admin/tenants?tenant=${encodeURIComponent(row.tenantId)}&from=leases`,
                                )
                              }
                              className="text-left font-medium text-blue-700 hover:underline"
                            >
                              {row.tenantName}
                            </button>
                            {Boolean(row.applicationUnread) && <NewBadge />}
                          </div>
                        </td>
                        <td className="px-4 py-4">
                          <button
                            onClick={() => openLease(row)}
                            className="text-left text-blue-700 hover:underline"
                          >
                            {row.leaseNumber}
                          </button>
                        </td>
                        <td className="px-4 py-4">
                          <button
                            onClick={() =>
                              navigate(
                                `/admin/rooms?room=${encodeURIComponent(row.roomId)}&view=details&from=leases`,
                              )
                            }
                            className="text-left text-blue-700 hover:underline"
                          >
                            {row.roomName || row.roomCode || `Room ${row.roomId}`}
                          </button>
                        </td>
                        <td className="px-4 py-4">{fmtDate(row.startDate)}</td>
                        <td className="px-4 py-4">
                          {fmtDate(row.startDate)} –{" "}
                          {row.endDate ? fmtDate(row.endDate) : "Open"}
                        </td>
                        <td className="px-4 py-4">{tenancyMonthLabel(row)}</td>
                        <td className="px-4 py-4">{money(row.monthlyRent)}</td>
                        {activeTab === "ended" && <td className="px-4 py-4">
                          <span className={`inline-flex whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium ${row.status === "terminated"
                            ? "bg-red-50 text-red-700" : "bg-stone-100 text-stone-700"}`}>
                            {row.status === "terminated" ? "Cancelled" : "Ended"}
                          </span>
                        </td>}
                        <td className="px-4 py-4 text-center">
                          <button
                            ref={(el) => {
                              if (el) actionRefs.set(row.id, el);
                              else actionRefs.delete(row.id);
                            }}
                            data-lease-actions
                            onClick={() => toggleMenu(row)}
                            aria-expanded={menuId === row.id}
                            className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border px-3 py-2 text-sm"
                          >
                            Actions
                            <ChevronDown size={14} />
                          </button>
                          {menuId === row.id &&
                            menuPosition &&
                            createPortal(
                              <div
                                data-lease-actions
                                style={{
                                  position: "fixed",
                                  top: menuPosition.top,
                                  left: menuPosition.left,
                                  zIndex: 1000,
                                }}
                                className="grid min-w-36 rounded-xl border border-stone-200 bg-white py-1 text-sm shadow-xl"
                              >
                                <button
                                  onClick={() => openLease(row)}
                                  className="px-4 py-2.5 text-left hover:bg-stone-50"
                                >
                                  View
                                </button>
                                {!row.tenantDeleted && row.status === "active" && (
                                  <button
                                    onClick={() => openLease(row, "edit")}
                                    className="px-4 py-2.5 text-left hover:bg-stone-50"
                                  >
                                    Edit
                                  </button>
                                )}
                                {row.status === "active" ? (
                                  <button
                                    onClick={() => deleteLease(row)}
                                    className="px-4 py-2.5 text-left text-red-600 hover:bg-red-50"
                                  >
                                    Delete
                                  </button>
                                ) : (
                                  <>
                                    {["ended", "terminated"].includes(row.status) && (
                                      <button
                                        onClick={() => openRestore(row)}
                                        disabled={Boolean(row.tenantDeleted)}
                                        title={row.tenantDeleted ? "Restore the tenant before restoring this lease." : undefined}
                                        className="px-4 py-2.5 text-left text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:text-stone-400"
                                      >
                                        Restore
                                      </button>
                                    )}
                                    <button
                                      onClick={() => deleteLease(row)}
                                      className="px-4 py-2.5 text-left text-red-600 hover:bg-red-50"
                                    >
                                      Delete
                                    </button>
                                  </>
                                )}
                              </div>,
                              document.body,
                            )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {visible.length === 0 && (
                  <p className="p-8 text-center text-sm text-stone-500">
                    No {activeTab} leases found.
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-sm text-stone-500">
                <span>
                  Showing {filtered.length ? page * pageSize + 1 : 0} to{" "}
                  {Math.min((page + 1) * pageSize, filtered.length)} of{" "}
                  {filtered.length} entries
                </span>
                <div className="flex items-center gap-2">
                  <button
                    disabled={page === 0}
                    onClick={() => changeListSection({ page: page - 1 })}
                    className="rounded border px-3 py-1.5 disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <span>
                    {page + 1} / {pageCount}
                  </span>
                  <button
                    disabled={page + 1 >= pageCount}
                    onClick={() => changeListSection({ page: page + 1 })}
                    className="rounded border px-3 py-1.5 disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            </div>
          </>
        )}
        {modal === "payment" && (
          <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4">
            <form
              onSubmit={recordPayment}
              className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl"
            >
              <div className="mb-5 flex items-start justify-between">
                <div>
                  <h3 className="text-lg font-semibold">Record Payment</h3>
                  <p className="mt-1 text-sm text-stone-500">
                    Record a confirmed payment for this lease.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setModal("")}
                  aria-label="Close"
                  className="grid size-11 shrink-0 place-items-center rounded-lg text-stone-600 hover:bg-stone-100"
                >
                  <X size={26} strokeWidth={3} />
                </button>
              </div>
              {error && (
                <p className="mb-4 rounded bg-red-50 p-3 text-sm text-red-700">
                  {error}
                </p>
              )}
              <label className="mb-4 block text-sm">
                Billing
                <select
                  required
                  value={invoice?.id || ""}
                  onChange={(e) => {
                    const item = lease.billings.find(
                      (x) => String(x.id) === e.target.value,
                    );
                    setInvoice(item || null);
                    setPaymentAmount(item ? String(item.balance) : "");
                  }}
                  className="mt-1.5 w-full rounded border px-3 py-2.5"
                >
                  {lease.billings
                    ?.filter((item) => Number(item.balance) > 0)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.invoiceNumber} · balance {money(item.balance)}
                      </option>
                    ))}
                </select>
              </label>
              <label className="mb-4 block text-sm">
                Amount
                <div className="mt-1.5 flex overflow-hidden rounded-lg border">
                  <span className="grid w-11 shrink-0 place-items-center border-r text-stone-500">
                    ₱
                  </span>
                  <input
                    required
                    type="number"
                    min="0.01"
                    step="0.01"
                    max={invoice?.balance || undefined}
                    value={paymentAmount}
                    onChange={(e) => setPaymentAmount(e.target.value)}
                    className="min-w-0 flex-1 px-3 py-2.5 outline-none"
                  />
                </div>
              </label>
              <div className="mb-5 grid gap-4 sm:grid-cols-2">
                <label className="text-sm">
                  Payment method
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value)}
                    className="mt-1.5 w-full rounded border px-3 py-2.5"
                  >
                    <option value="cash">Cash</option>
                    <option value="bank_transfer">Bank transfer</option>
                    <option value="gcash">GCash</option>
                    <option value="maya">Maya</option>
                    <option value="direct_to_owner">Direct to Owner</option>
                    <option value="other">Other</option>
                  </select>
                </label>
                <label className="text-sm">
                  Recorded by
              <PaymentRecorder />
                </label>
                <label className="text-sm">
                  Paid date
                  <input
                    required
                    type="date"
                    value={paidDate}
                    onChange={(e) => setPaidDate(e.target.value)}
                    className="mt-1.5 w-full rounded border px-3 py-2.5"
                  />
                </label>
              </div>
              <label className="mb-5 block text-sm">
                Reference Number{paymentRequiresReference(paymentMethod) && " *"}
                <input
                  name="reference"
                  required={paymentRequiresReference(paymentMethod)}
                  maxLength={200}
                  className="mt-1.5 w-full rounded border px-3 py-2.5"
                />
              </label>
              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setModal("")}
                  className="rounded border px-4 py-2"
                >
                  Cancel
                </button>
                <button className="rounded bg-blue-700 px-4 py-2 font-semibold text-white">
                  Save payment
                </button>
              </div>
            </form>
          </div>
        )}
        {restoreTarget && <RestoreLeaseDialog lease={restoreTarget} tenants={tenants} rooms={rooms} error={error}
          onClose={() => setRestoreTarget(null)} onSave={data => restoreLease(restoreTarget, data)} />}
        {invoicePreview && (
          <InvoiceDocument
            lease={lease}
            invoice={invoicePreview}
            onClose={() => setInvoicePreview(null)}
          />
        )}
        {receiptPayment && lease && (
          <PaymentReceiptDocument
            payment={receiptPayment}
            lease={lease}
            billing={receiptPayment.billingDetails || lease.billings?.find(
              (item) => String(item.id) === String(receiptPayment.invoiceId),
            )}
            onClose={() => setReceiptPayment(null)}
          />
        )}
      </div>
    </AdminFrame>
  );
}

function PaymentEditDialog({ payment, onClose, onSubmit, error, busy }) {
  const [method, setMethod] = useState(payment?.method || "cash");
  const referenceRequired = paymentRequiresReference(method);
  if (!payment) return null;
  return (
    <div className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto bg-black/40 p-4">
      <form
        onSubmit={onSubmit}
        className="my-8 w-full max-w-3xl rounded-xl bg-white shadow-xl"
      >
        <div className="flex items-start justify-between border-b p-6">
          <div>
            <h3 className="text-lg font-semibold">
              Edit {paymentNumber(payment)}
            </h3>
            <p className="mt-1 text-sm text-stone-500">
              The linked billing status updates after saving.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-xl text-stone-400"
          >
            ×
          </button>
        </div>
        {error && (
          <p className="mx-6 mt-4 rounded bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        )}
        <div className="grid gap-5 p-6 sm:grid-cols-2">
          <label className="block text-sm font-medium">
            Amount *
            <div className="mt-1.5 flex overflow-hidden rounded-lg border">
              <span className="grid w-16 shrink-0 place-items-center border-r text-stone-500">
                PHP
              </span>
              <input
                name="amount"
                required
                type="number"
                min="0.01"
                step="0.01"
                defaultValue={payment.amount}
                className="min-w-0 flex-1 px-3 py-3 font-normal"
              />
            </div>
          </label>
          <label className="block text-sm font-medium">
            Payment Date *
            <input
              name="paidDate"
              type="date"
              required
              defaultValue={String(payment.paidAt || "").slice(0, 10)}
              className="mt-1.5 w-full rounded-lg border px-3 py-3 font-normal"
            />
          </label>
          <label className="block text-sm font-medium">
            Payment Method *
            <select
              name="method"
              value={method}
              onChange={(event) => setMethod(event.target.value)}
              disabled={payment.method === "security_deposit_credit"}
              className="mt-1.5 w-full rounded-lg border bg-white px-3 py-3 font-normal"
            >
              {payment.method === "security_deposit_credit" && (
                <option value="security_deposit_credit">Security Deposit credit</option>
              )}
              <option value="cash">Cash</option>
              <option value="bank_transfer">Bank Transfer</option>
              <option value="gcash">GCash</option>
              <option value="maya">Maya</option>
              <option value="cheque">Cheque</option>
              <option value="direct_to_owner">Direct to Owner</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label className="block text-sm font-medium">
            Reference Number{referenceRequired && " *"}
            <input
              name="reference"
              defaultValue={payment.reference || ""}
              required={referenceRequired}
              maxLength={200}
              className="mt-1.5 w-full rounded-lg border px-3 py-3 font-normal"
            />
          </label>
          <label className="block text-sm font-medium sm:col-span-2">
            Notes
            <textarea
              name="notes"
              defaultValue={payment.notes || ""}
              rows="3"
              className="mt-1.5 w-full rounded-lg border p-3 font-normal"
            />
          </label>
        </div>
        <div className="flex justify-end gap-3 border-t p-5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border px-4 py-2.5"
          >
            Cancel
          </button>
          <button
            disabled={busy}
            className="rounded-lg bg-blue-700 px-5 py-2.5 font-semibold text-white"
          >
            {busy ? "Saving…" : "Save Payment"}
          </button>
        </div>
      </form>
    </div>
  );
}

function paymentRequiresReference(method) {
  return false;
}

function BillingPaymentDialog({
  selected,
  onSaved,
  onClose,
  today,
}) {
  const { confirm } = useAdminInteractions();
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("cash");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [availableCredit, setAvailableCredit] = useState(null);
  const referenceRequired = paymentRequiresReference(method);
  useEffect(() => {
    if (!selected?.leaseId) return;
    let active = true;
    setAvailableCredit(null);
    api(`/api/admin/leases/${selected.leaseId}/deposit-credit?invoiceId=${selected.id}`)
      .then((result) => { if (active) setAvailableCredit(Number(result.available || 0)); })
      .catch(() => { if (active) setAvailableCredit(0); });
    return () => { active = false; };
  }, [selected?.leaseId, selected?.id]);
  if (!selected) return null;

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const description = method === "other" ? String(form.get("description") || "").trim() : null;
    if (method === "other" && !description) {
      setError("Enter a description for the Other payment method.");
      return;
    }
    if (!(await confirm({
      title: `Record payment of ${precisePesoFormat.format(amount)}?`,
      message: selected.invoiceNumber,
      confirmLabel: "Record payment",
    }))) return;
    setBusy(true);
    setError("");
    try {
      await api(
        `/api/admin/leases/${selected.leaseId}/billings/${selected.id}/payments`,
        {
          method: "POST",
          body: JSON.stringify({
            amount: Number(amount),
            paymentMethod: form.get("method"),
            description,
            paidDate: form.get("paidDate"),
            externalReference: String(form.get("reference") || "").trim() || null,
          }),
        },
      );
      await onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto bg-black/40 p-4">
      <form
        onSubmit={submit}
        className="w-full max-w-2xl rounded-xl bg-white shadow-xl"
      >
        <div className="border-b p-6">
          <div className="flex justify-between">
            <div>
              <h3 className="text-lg font-semibold">
                Add Payment — {selected.invoiceNumber}
              </h3>
              <p className="mt-1 text-sm text-stone-500">
                {selected.tenantName} · Remaining balance{" "}
                <strong>{precisePesoFormat.format(selected.balance)}</strong>
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              aria-label="Close"
              className="grid size-11 shrink-0 place-items-center rounded-lg text-stone-600 hover:bg-stone-100"
            >
              <X size={26} strokeWidth={3} />
            </button>
          </div>
        </div>
        {error && (
          <p className="mx-6 mt-4 rounded bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        )}
        <div className="grid gap-5 p-6 sm:grid-cols-2">
          <div>
            <label htmlFor="billing-payment-amount" className="block text-sm font-medium">Amount paid *</label>
            <div className="mt-1.5 flex">
              <span className="rounded-l-lg border border-r-0 px-4 py-3 text-stone-500">
                ₱
              </span>
              <input
                id="billing-payment-amount"
                required
                type="number"
                min="0.01"
                step="0.01"
                max={method === "security_deposit_credit"
                  ? Math.min(Number(selected.balance), availableCredit ?? 0)
                  : selected.balance}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="min-w-0 flex-1 border px-3 py-3"
              />
              <button
                type="button"
                onClick={() => setAmount(String(method === "security_deposit_credit"
                  ? Math.min(Number(selected.balance), availableCredit ?? 0)
                  : selected.balance))}
                className="rounded-r-lg border border-blue-600 px-3 text-sm font-semibold text-blue-700"
              >
                Full balance
              </button>
            </div>
            <p className="mt-2 text-xs text-stone-500">
              {method === "security_deposit_credit"
                ? `Security deposit from this lease's billing charges available for rent: ${precisePesoFormat.format(availableCredit ?? 0)}.`
                : "Enter less than the balance for a partial payment."}
            </p>
          </div>
          <label className="block text-sm font-medium">
            Payment method *
            <select
              name="method"
              value={method}
              onChange={(event) => {
                setMethod(event.target.value);
                if (event.target.value === "security_deposit_credit")
                  setAmount(String(Math.min(Number(selected.balance), availableCredit ?? 0)));
              }}
              className="mt-1.5 w-full rounded-lg border bg-white px-3 py-3"
            >
              <option value="cash">Cash</option>
              <option value="bank_transfer">Bank Transfer</option>
              <option value="gcash">GCash</option>
              <option value="maya">Maya</option>
              <option value="cheque">Cheque</option>
              <option value="direct_to_owner">Direct to Owner</option>
              <option value="other">Other</option>
              <option value="security_deposit_credit" disabled={!availableCredit}>
                {availableCredit ? "Security Deposit" : "Security Deposit (not available on this lease)"}
              </option>
            </select>
          </label>
          <label className="block text-sm font-medium">
            Recorded by
              <PaymentRecorder />
          </label>
          <label className="block text-sm font-medium">
            Payment date
            <input
              name="paidDate"
              type="date"
              required
              defaultValue={today}
              className="mt-1.5 w-full rounded-lg border px-3 py-3"
            />
          </label>
          <label className="block text-sm font-medium">
            Reference number{referenceRequired && " *"}
            <input
              name="reference"
              required={referenceRequired}
              maxLength={200}
              className="mt-1.5 w-full rounded-lg border px-3 py-3"
            />
          </label>
          {method === "other" && (
            <label className="block text-sm font-medium">
              Description *
              <input name="description" required maxLength={255}
                className="mt-1.5 w-full rounded-lg border px-3 py-3" />
            </label>
          )}
        </div>
        <div className="flex justify-end gap-3 border-t p-5">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-lg border px-4 py-2"
          >
            Cancel
          </button>
          <button
            disabled={busy}
            className="rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white"
          >
            {busy ? "Saving…" : "Record Payment"}
          </button>
        </div>
      </form>
    </div>
  );
}
function billingEditAmounts(billing, charges, includeRent) {
  const cents = (amount) => Math.round(Number(amount || 0) * 100);
  const keptIds = new Set(charges.filter((charge) => charge.id != null).map((charge) => String(charge.id)));
  const linkedPaymentIds = new Set(
    (billing?.charges || [])
      .filter((charge) => charge.id != null && !keptIds.has(String(charge.id)))
      .flatMap((charge) => (charge.linkedPaymentIds || []).map(String)),
  );
  const confirmed = (billing?.payments || []).filter((payment) => payment.status === "confirmed");
  const originalPaid = billing?.amountPaid == null
    ? confirmed.reduce((sum, payment) => sum + cents(payment.amount), 0)
    : cents(billing.amountPaid);
  const voidedCents = confirmed.reduce((sum, payment) =>
    linkedPaymentIds.has(String(payment.id)) ? sum + cents(payment.amount) : sum, 0);
  const rent = billing?.type === "rent"
    ? billing.rentDue ?? billing.monthlyRent
    : billing?.leaseMonthlyRent ?? billing?.monthlyRent;
  const rentCents = includeRent ? cents(rent) : 0;
  const chargeCents = charges.reduce((sum, charge) => sum + cents(charge.amount), 0);
  return {
    rentCents,
    chargeCents,
    totalCents: rentCents + chargeCents,
    paidCents: Math.max(0, originalPaid - voidedCents),
    voidedCents,
    hasLinkedPaymentsToVoid: linkedPaymentIds.size > 0,
  };
}

function displayedPromise(note) {
  return note.replace(/^(The tenant and the owner agreed that the tenant will pay|The tenant agreed to pay) (₱[\d,]+\.\d{2}) on or before (.+)\.$/, "$1 the $2 balance on or before $3.");
}

function promiseDateLabel(iso) {
  const [year, month, day] = iso.split("-");
  return `${month}/${day}/${year}`;
}

const promiseReasonPrefix = "The tenant requested more time because";

function PromissoryNotes({ billing, today }) {
  const { confirm } = useAdminInteractions();
  const endpoint = `/api/admin/billings/${billing.id}/promissory-notes`;
  const [notes, setNotes] = useState(null);
  const [error, setError] = useState("");
  const [requestId, setRequestId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState(null);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState("");
  const suggestion = `The tenant and the owner agreed that the tenant will pay the ${precisePesoFormat.format(Number(amount) || 0)} balance on or before ${date ? promiseDateLabel(date) : "[payment date]"}.`;
  useEffect(() => {
    const controller = new AbortController();
    api(endpoint, { signal: controller.signal }).then(setNotes).catch(e => {
      if (!controller.signal.aborted) setError(e.message);
    });
    return () => controller.abort();
  }, [endpoint]);

  function startNote() {
    if (Number(billing.balance) > 0) {
      setAmount(billing.balance);
      setDate("");
      setDraft(null);
      setRequestId(crypto.randomUUID());
      return;
    }
    confirm({
      title: "No outstanding balance",
      message: "A promissory note can only be recorded for a billing with an unpaid balance.",
      warning: true,
      acknowledgeOnly: true,
      confirmLabel: "OK",
    });
  }
  async function save(event) {
    event.preventDefault();
    if (busy) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    fields.reason = fields.reason.trim();
    fields.note = fields.note.trim();
    if (!fields.reason || !fields.note || fields.reason === promiseReasonPrefix) {
      setError("Enter a reason and a promissory note.");
      return;
    }
    if (!(await confirm({ title: "Save promissory note?", message: `${precisePesoFormat.format(fields.amount)} balance promised to pay by ${promiseDateLabel(fields.promisedDate)}`, confirmLabel: "Save note" }))) return;
    setBusy(true);
    setError("");
    try {
      const updated = await api(endpoint, { method: "POST", body: JSON.stringify({ ...fields, requestId }) });
      setNotes(updated);
      setRequestId(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(note) {
    if (busy || !(await confirm({ title: "Are you sure you want to delete this promissory note?", message: `Remove the promise of ${precisePesoFormat.format(note.amount)} due ${promiseDateLabel(note.promisedDate)} from this billing and invoice?`, warning: true, confirmLabel: "Delete note" }))) return;
    setBusy(true);
    setError("");
    try {
      setNotes(await api(`${endpoint}/${note.id}`, { method: "DELETE" }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const field = "mt-1 block w-full rounded-lg border px-3 py-2 font-normal";
  return (
    <section className="mt-5 space-y-4 rounded-xl border bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-lg font-semibold">Promissory notes</h3>
        {!requestId && notes && !billing.tenantDeleted && !billing.isDeleted && billing.status !== "void" &&
          <button className="rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white"
            onClick={startNote}>Record promissory note</button>}
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {requestId && <form onSubmit={save} className="grid gap-4 rounded-lg bg-stone-50 p-4 text-sm sm:grid-cols-2">
        <p className="sm:col-span-2">Unpaid balance <strong>{precisePesoFormat.format(billing.balance)}</strong></p>
        <label>Promised amount (PHP)<input className={field} type="number" name="amount" min="0.01" step="0.01" max={billing.balance} value={amount} onChange={e => setAmount(e.target.value)} required /></label>
        <label>Promised payment date<input className={field} type="date" name="promisedDate" value={date} onChange={e => setDate(e.target.value)} min={today} required /></label>
        <div className="sm:col-span-2">
          <label htmlFor="promise-reason">Reason for short or deferred payment</label>
          <textarea id="promise-reason" name="reason" className={field} maxLength={500}
            defaultValue={promiseReasonPrefix + " "} placeholder="Enter the reason." required />
        </div>
        <label className="sm:col-span-2">Promissory note
          <textarea name="note" className={field} maxLength={2000} value={draft ?? suggestion}
            onChange={e => setDraft(e.target.value)} placeholder="Enter the promissory note." required />
        </label>
        <div className="flex justify-end gap-3 sm:col-span-2">
          <button type="button" disabled={busy} onClick={() => { setRequestId(null); setError(""); }}>Cancel</button>
          <button disabled={busy} className="rounded-lg bg-emerald-900 px-4 py-2 text-white">{busy ? "Saving…" : "Save note"}</button>
        </div>
      </form>}
      {notes?.map(note => <article key={note.id} className="space-y-2 border-t pt-4 text-sm">
        <div className="flex items-center justify-between gap-3">
          <p className="font-semibold">{precisePesoFormat.format(note.amount)} balance promised to pay by {promiseDateLabel(note.promisedDate)}</p>
          <button type="button" disabled={busy} onClick={() => remove(note)} aria-label="Delete note" title="Delete note"
            className="grid size-12 shrink-0 place-items-center rounded-lg text-red-700 hover:bg-red-50">
            <Trash2 size={26} aria-hidden="true" />
          </button>
        </div>
        <p>Unpaid balance when recorded: {precisePesoFormat.format(note.unpaid)}</p>
        <p className="whitespace-pre-wrap break-words"><strong>Reason:</strong> {note.reason}</p>
        <p className="whitespace-pre-wrap break-words"><strong>Note:</strong> {displayedPromise(note.note)}</p>
        <p className="text-xs text-stone-500">Recorded by {note.recordedBy} · {fmtDateTime(note.recordedAt)}</p>
      </article>)}
      {!notes?.length && !error && <p className="text-sm text-stone-500">{notes ? "No promissory notes recorded." : "Loading promissory notes…"}</p>}
    </section>
  );
}

function BillingPage() {
  const { confirm } = useAdminInteractions();
  const location = useLocation();
  const [navigate, goBack] = useAdminNavigation();
  const [{ query, period, status, page, pageSize }, setList, changeListSection] = useAdminListHistory("billings", {
    query: "",
    period: "",
    status: "all",
    page: 0,
    pageSize: 10,
  });
  const setQuery = (value) => setList("query", value);
  const setPage = (value) => setList("page", value);
  const setPageSize = (value) => setList("pageSize", value);
  const [screen, setScreen] = useAdminOverlay("billing-screen");
  const [paymentEdit, setPaymentEdit] = useAdminOverlay("billing-payment-edit");
  const returnToPayments =
    new URLSearchParams(location.search).get("from") === "payments";
  const billingReturnParams = new URLSearchParams(location.search);
  const returnToLease = billingReturnParams.get("from") === "lease";
  const returnLeaseId = billingReturnParams.get("leaseId");
  const routeInvoiceId = String(screen?.invoiceId ?? billingReturnParams.get("invoiceId") ?? "");
  const creating = billingReturnParams.get("create") === "1";
  const [rows, setRows] = useState([]),
    [leases, setLeases] = useState([]),
    [selected, setSelected] = useState(null),
    [busy, setBusy] = useState(false),
    [actionMenu, setActionMenu] = useState(null),
    [includeRent, setIncludeRent] = useState(true),
    [paymentReceived, setPaymentReceived] = useState(false),
    [createPaymentMethod, setCreatePaymentMethod] = useState("cash"),
    [createPaymentAmount, setCreatePaymentAmount] = useState(""),
    [createDepositCredit, setCreateDepositCredit] = useState(0),
    [editDepositCredit, setEditDepositCredit] = useState(0),
    [charges, setCharges] = useState([
      { description: "", type: "other", amount: "" },
    ]),
    [selectedLeaseId, setSelectedLeaseId] = useState(""),
    [chosenBillingMonth, setChosenBillingMonth] = useState(""),
    [editCoverageMonth, setEditCoverageMonth] = useState(""),
    [editCharges, setEditCharges] = useState([]),
    [editStatus, setEditStatus] = useState("unpaid"),
    [directPaymentMethod, setDirectPaymentMethod] = useState("none"),
    [directPaymentDate, setDirectPaymentDate] = useState(""),
    [editPaymentReceived, setEditPaymentReceived] = useState(false),
    [editPaymentAmount, setEditPaymentAmount] = useState(""),
    [editPaymentMethod, setEditPaymentMethod] = useState("cash"),
    [editPaymentDescription, setEditPaymentDescription] = useState(""),
    [editPaymentDate, setEditPaymentDate] = useState(""),
    [editPaymentReference, setEditPaymentReference] = useState("");
  const modal = creating ? "create"
    : routeInvoiceId && String(selected?.id) === routeInvoiceId ? screen?.mode || "view" : "";
  const paymentReturnToDetails = Boolean(screen?.returnToDetails);
  const billingSection = modal === "payment"
    ? (paymentReturnToDetails ? "view" : "list")
    : modal || "list";
  const [notice, setNotice, setNextNotice] = useAdminSectionMessage(billingSection);
  const [error, setError] = useAdminSectionMessage(`${modal}:${paymentEdit?.id ?? ""}`);
  function closeBillingView() {
    if (screen) setScreen(null);
    else if (creating || routeInvoiceId) goBack(returnToPayments ? "/admin/payments" : returnToLease && returnLeaseId
      ? `/admin/leases?lease=${encodeURIComponent(returnLeaseId)}&view=detail` : "/admin/billings");
  }
  function setModal(mode) {
    if (mode === "" || mode === "view") {
      closeBillingView();
    } else if (selected) {
      if (mode === "edit") prepareBillingForm(selected);
      setScreen({ mode, invoiceId: selected.id, returnToDetails: modal === "view" });
    }
  }
  const createReferenceRequired =
    paymentRequiresReference(createPaymentMethod);
  const editReferenceRequired = paymentRequiresReference(editPaymentMethod);
  const invoiceLease = leases.find(
    (lease) => String(lease.id) === String(selected?.leaseId),
  );
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
  const editAmounts = billingEditAmounts(selected, editCharges, includeRent);
  const editedBillingTotal = editAmounts.totalCents / 100;
  const selectedPaidTotal = editAmounts.paidCents / 100;
  const editedBillingBalance = Math.max(0, editAmounts.totalCents - editAmounts.paidCents) / 100;
  const projectedBillingPaid =
    selectedPaidTotal +
    (editPaymentReceived ? Number(editPaymentAmount || 0) : 0);
  const partialStatusInvalid =
    editStatus === "partially_paid" &&
    !(selectedPaidTotal > 0 && selectedPaidTotal < editedBillingTotal) &&
    !(projectedBillingPaid > 0 && projectedBillingPaid < editedBillingTotal);
  const billingIsFullyPaid =
    editAmounts.totalCents > 0 && editAmounts.paidCents >= editAmounts.totalCents;
  const paidRentCannotBeRemoved = selected?.type === "rent" && Number(selected?.amountPaid || 0) > 0;
  const selectedLease = leases.find(
    (item) => String(item.id) === String(selectedLeaseId),
  );
  const createBillingMonth = chosenBillingMonth || nextLeaseBillingMonth(selectedLease, rows);
  const monthlyRent = includeRent ? Number(selectedLease?.monthlyRent || 0) : 0;
  const createCreditLimit = Math.min(createDepositCredit, monthlyRent);
  const editCreditLimit = Math.min(editDepositCredit, editedBillingBalance);
  useEffect(() => {
    setCreateDepositCredit(0);
    if (!creating || !selectedLeaseId) return;
    let active = true;
    api(`/api/admin/leases/${selectedLeaseId}/deposit-credit`)
      .then((result) => { if (active) setCreateDepositCredit(Number(result.available || 0)); })
      .catch(() => {});
    return () => { active = false; };
  }, [creating, selectedLeaseId]);
  useEffect(() => {
    setEditDepositCredit(0);
    if (modal !== "edit" || !selected?.leaseId || !selected?.id) return;
    let active = true;
    api(`/api/admin/leases/${selected.leaseId}/deposit-credit?invoiceId=${selected.id}`)
      .then((result) => { if (active) setEditDepositCredit(Number(result.available || 0)); })
      .catch(() => {});
    return () => { active = false; };
  }, [modal, selected?.leaseId, selected?.id]);
  const billableCharges = charges.filter(
    (item) =>
      Number(item.amount) > 0 &&
      (item.type !== "other" || item.description.trim()),
  );
  const chargesTotal = billableCharges.reduce(
    (sum, item) => sum + Number(item.amount || 0),
    0,
  );
  async function load() {
    setError("");
    try {
      const [leaseRows, billingRows] = await Promise.all([
        api("/api/admin/leases"),
        api("/api/admin/billings"),
      ]);
      setLeases(leaseRows);
      setRows(billingRows);
      return billingRows;
    } catch (e) {
      setError(e.message);
      return null;
    }
  }
  useEffect(() => {
    if (!routeInvoiceId) {
      setSelected(null);
      load();
    }
  }, [routeInvoiceId]);
  useEffect(() => {
    if (!routeInvoiceId || String(selected?.id) === routeInvoiceId) return;
    let active = true;
    api(`/api/admin/billings?invoiceId=${encodeURIComponent(routeInvoiceId)}`)
      .then((billing) => {
        if (!billing?.id) throw new Error("Billing was not found");
        if (!active) return;
        prepareBillingForm(billing);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [routeInvoiceId]);
  useEffect(() => setActionMenu(null), [location.key]);
  useEffect(() => {
    if (creating) {
      setSelectedLeaseId(returnLeaseId || "");
      setChosenBillingMonth("");
      setIncludeRent(true);
      setCharges([{ description: "", type: "other", amount: "" }]);
      setPaymentReceived(false);
      setCreatePaymentMethod("cash");
      setCreatePaymentAmount("");
    }
  }, [location.search, creating]);
  useEffect(() => {
    if (!actionMenu) return;
    const close = (event) => {
      if (!event.target.closest("[data-billing-actions]")) setActionMenu(null);
    };
    const closeOnScroll = () => setActionMenu(null);
    document.addEventListener("pointerdown", close);
    window.addEventListener("scroll", closeOnScroll, true);
    window.addEventListener("resize", closeOnScroll);
    return () => {
      document.removeEventListener("pointerdown", close);
      window.removeEventListener("scroll", closeOnScroll, true);
      window.removeEventListener("resize", closeOnScroll);
    };
  }, [actionMenu]);
  const filtered = rows.filter(
    (row) =>
      `${row.invoiceNumber} ${row.tenantName} ${row.roomName} ${row.roomCode}`
        .toLowerCase()
        .includes(query.toLowerCase()) &&
      (!period || billingMonth(row.invoiceNumber, row.periodStart) === period) &&
      (status === "all" || row.status === status),
  );
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const visibleBillings = filtered.slice(
    page * pageSize,
    (page + 1) * pageSize,
  );
  useEffect(() => {
    if (rows.length && page >= pageCount) setPage(pageCount - 1);
  }, [rows.length, page, pageCount]);
  function startCreateBilling() {
    setError("");
    navigate("/admin/billings?create=1");
  }
  async function create(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const paymentAmount = paymentReceived
        ? Number(form.get("paymentAmount") || 0)
        : 0;
      const totalDue = monthlyRent + chargesTotal;
      const enteredChargeRows = charges.filter(
        (item) => item.description.trim() || String(item.amount).trim(),
      );
      const invalidCharge = enteredChargeRows.some(
        (item) =>
          !Number.isFinite(Number(item.amount)) ||
          Number(item.amount) <= 0 ||
          (item.type === "other" && !item.description.trim()),
      );
      if (invalidCharge) {
        setError("Enter an amount above zero for each charge. Other charges also need a description.");
        return;
      }
      if (enteredChargeRows.some((item) => item.type === "security_deposit" && Number(item.amount) > Number(selectedLease?.monthlyRent || 0))) {
        setError("Security deposit charge cannot exceed one month of rent.");
        return;
      }
      const coveragePreview = leaseBillingCoverage(
        selectedLease?.startDate, selectedLease?.endDate, createBillingMonth,
      );
      if (!selectedLease || coveragePreview === "Select a lease"
        || coveragePreview.startsWith("Billing month is")) {
        setError(coveragePreview === "Select a lease" ? "Select an active lease." : coveragePreview);
        return;
      }
      const requestedStatus = String(form.get("status") || "unpaid");
      if (totalDue <= 0) {
        setError("Add rent or at least one charge with an amount above zero.");
        return;
      }
      if (!paymentReceived && requestedStatus !== "unpaid") {
        setError("Turn on Payment Received and enter an amount before marking a billing paid or partial.");
        return;
      }
      if (paymentReceived && paymentAmount > totalDue) {
        setError("The payment amount cannot be greater than the billing total.");
        return;
      }
      if (paymentReceived && createPaymentMethod === "security_deposit_credit" && paymentAmount > createCreditLimit) {
        setError("Security deposit credit cannot exceed the available deposit or monthly rent.");
        return;
      }
      const payload = {
        leaseId: Number(form.get("leaseId")),
        includeRent,
        coverageMonth: `${createBillingMonth}-01`,
        issuedDate: form.get("issuedDate"),
        dueDate: form.get("dueDate"),
        status: paymentReceived
          ? paymentAmount >= totalDue
            ? "paid"
            : "partially_paid"
          : "unpaid",
        notes: form.get("notes"),
        charges: billableCharges.map((item) => ({
          ...item,
          amount: Number(item.amount),
        })),
        paymentAmount: paymentReceived ? paymentAmount : null,
        paymentMethod: form.get("paymentMethod") || "cash",
        paidDate: form.get("paidDate") || form.get("issuedDate"),
        paymentReference:
          String(form.get("paymentReference") || "").trim() || null,
        paymentDescription: createPaymentMethod === "other" ? String(form.get("paymentDescription") || "").trim() : null,
      };
      if (!(await confirm({
        title: "Create billing?",
        message: paymentReceived ? `This also records a payment of ${precisePesoFormat.format(paymentAmount)}.` : undefined,
        confirmLabel: "Create billing",
      }))) return;
      await api(`/api/admin/leases/${payload.leaseId}/billings`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (!returnToLease) setNextNotice("list", "Billing created.");
      closeBillingView();
      setCharges([{ description: "", type: "other", amount: "" }]);
      setPaymentReceived(false);
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function onBillingPaymentSaved() {
    setNextNotice(paymentReturnToDetails ? "view" : "list", "Payment recorded.");
    if (paymentReturnToDetails) {
      await refreshSelectedBilling();
    } else {
      await load();
    }
    closeBillingView();
  }
  function startEditPayment(payment) {
    if (payment.status !== "confirmed" || Number(payment.editLocked)) {
      confirm({
        title: "Payment cannot be edited",
        message: Number(payment.editLocked)
          ? "This payment is linked to a used or refunded security deposit. Its financial history is locked."
          : "Only approved payments can be edited.",
        acknowledgeOnly: true,
        confirmLabel: "OK",
      });
      return;
    }
    setNotice("");
    setPaymentEdit(payment);
    setError("");
  }
  async function refreshSelectedBilling() {
    if (!selected) return;
    const selectedId = selected.id;
    const updated = await api(`/api/admin/billings?invoiceId=${encodeURIComponent(selectedId)}`);
    setSelected(updated);
    setEditCharges(
      (updated.charges || []).map((item) => ({
        ...item,
        amount: String(item.amount),
      })),
    );
    setIncludeRent(updated.type === "rent");
    setEditStatus(updated.status === "overdue" ? "unpaid" : updated.status || "unpaid");
    const billingRows = await api("/api/admin/billings").catch(() => null);
    if (billingRows) setRows(billingRows);
  }
  async function savePaymentEdit(event) {
    event.preventDefault();
    if (!selected || !paymentEdit) return;
    const form = new FormData(event.currentTarget);
    if (!(await confirm({ title: `Save changes to ${paymentNumber(paymentEdit)}?`, confirmLabel: "Save changes" }))) return;
    setBusy(true);
    setError("");
    try {
      await api(
        `/api/admin/leases/${selected.leaseId}/payments/${paymentEdit.id}`,
        {
          method: "PUT",
          body: JSON.stringify({
            amount: Number(form.get("amount")),
            paymentMethod: form.get("method"),
            paidDate: form.get("paidDate"),
            externalReference: String(form.get("reference") || "").trim() || null,
            paymentFor: paymentEdit.paymentFor || "room_rent",
            description: paymentEdit.description || null,
            coverageMonth: paymentEdit.coverageMonth
              ? `${paymentEdit.coverageMonth}-01`
              : null,
            notes: form.get("notes") || null,
          }),
        },
      );
      setNotice("Payment updated.");
      setPaymentEdit(null);
      await refreshSelectedBilling();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function voidConnectedPayment(payment) {
    if (!selected || !["pending", "confirmed"].includes(payment.status)) return;
    if (Number(payment.editLocked)) {
      await confirm({
        title: "Payment cannot be voided",
        message: "This payment is linked to a used or refunded security deposit. Its financial history is locked.",
        acknowledgeOnly: true,
        confirmLabel: "OK",
      });
      return;
    }
    const path = paymentVoidPath(selected.leaseId, payment.id);
    if (!(await confirm({
      title: `Void payment ${paymentNumber(payment)}?`,
      message: "The payment stays in your records. Its amount will be removed from the bill until restored.",
      confirmLabel: "Void payment",
      delayMs: 10_000,
      warning: true,
    }))) return;
    setBusy(true);
    setError("");
    try {
      const result = await api(path, { method: "POST" });
      if (result.invoiceStatus && result.invoiceStatus !== "unlinked")
        setEditStatus(result.invoiceStatus);
      setNotice("Payment voided.");
      await refreshSelectedBilling();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function restoreConnectedPayment(payment) {
    if (!selected || payment.status !== "void") return;
    if (!(await confirm({
      title: `Restore payment ${paymentNumber(payment)}?`,
      message: "The payment will count toward the billing again. Restoration is blocked if the billing has changed or the payment would exceed its remaining balance.",
      confirmLabel: "Restore payment",
      delayMs: 5_000,
      warning: true,
    }))) return;
    setBusy(true);
    setError("");
    try {
      const result = await api(paymentRestorePath(selected.leaseId, payment.id), { method: "POST" });
      if (result.invoiceStatus && result.invoiceStatus !== "unlinked")
        setEditStatus(result.invoiceStatus);
      setNotice("Payment restored.");
      await refreshSelectedBilling();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  function prepareBillingForm(row) {
    setSelected(row);
    setEditCoverageMonth(billingMonth(row.invoiceNumber, row.periodStart));
    setEditCharges(
      (row.charges || []).map((item) => ({
        ...item,
        amount: String(item.amount),
      })),
    );
    setIncludeRent(row.type === "rent");
    setEditStatus(row.status === "overdue" ? "unpaid" : row.status || "unpaid");
    setDirectPaymentMethod("none");
    setDirectPaymentDate(today);
    setEditPaymentReceived(false);
    setEditPaymentAmount("");
    setEditPaymentMethod("cash");
    setEditPaymentDescription("");
    setEditPaymentDate(today);
    setEditPaymentReference("");
  }
  function openBilling(row, mode) {
    if (mode === "edit" && row.tenantDeleted) return;
    setError("");
    setActionMenu(null);
    setSelected(null);
    setScreen({ mode, invoiceId: row.id });
  }
  function removeBillingCharge(index) {
    if (editCharges[index]?.type === "security_deposit" && editCharges[index]?.lockedForPayment) return;
    const remainingCharges = editCharges.filter((_, i) => i !== index);
    setEditCharges(remainingCharges);
    if (editStatus === "void" || directPaymentMethod !== "none") return;
    const { totalCents, paidCents } = billingEditAmounts(selected, remainingCharges, includeRent);
    const paidAfterEdit = paidCents + (editPaymentReceived ? Math.round(Number(editPaymentAmount || 0) * 100) : 0);
    setEditStatus(paidAfterEdit >= totalCents ? "paid" : paidAfterEdit > 0 ? "partially_paid" : "unpaid");
  }
  async function editBilling(event) {
    event.preventDefault();
    if (!selected?.id) {
      setError("Select a billing before saving changes.");
      return;
    }
    setError("");
    const coveragePreview = leaseBillingCoverage(
      selected.leaseStartDate, selected.leaseEndDate, editCoverageMonth,
    );
    if (coveragePreview.startsWith("Billing month is")) {
      setError(coveragePreview);
      return;
    }
    const coverageChanged = editCoverageMonth !== billingMonth(selected.invoiceNumber, selected.periodStart);
    if (editCoverageMonth < billingMonth(selected.invoiceNumber, selected.periodStart)) {
      setError("Choose the current billing month or a later month.");
      return;
    }
    if (paidRentCannotBeRemoved && !includeRent) {
      setError("Keep lease rent on this billing because it has a confirmed payment. The unpaid charges remain in its balance.");
      return;
    }
    const form = new FormData(event.currentTarget);
    const enteredCharges = editCharges.filter(
      (item) => String(item.description || "").trim() || String(item.amount).trim(),
    );
    const hasIncompleteCharge = enteredCharges.some(
      (item) =>
        !Number.isFinite(Number(item.amount)) ||
        Number(item.amount) <= 0 ||
        (item.type === "other" && !String(item.description || "").trim()),
    );
    if (hasIncompleteCharge) {
      setError("Enter an amount above zero for each charge. Other charges also need a description.");
      return;
    }
    if (enteredCharges.some((item) => item.type === "security_deposit" && Number(item.amount) > Number(selected?.leaseMonthlyRent || 0) &&
      (!item.id || Number(item.amount) !== Number(selected.charges?.find((charge) => String(charge.id) === String(item.id) && charge.type === "security_deposit")?.amount)))) {
      setError("Security deposit charge cannot exceed one month of rent.");
      return;
    }
    const chargesToSave = enteredCharges.map((item) => ({
      ...item,
      amount: Number(item.amount),
    }));
    const { totalCents: nextTotalCents, paidCents, voidedCents, hasLinkedPaymentsToVoid } =
      billingEditAmounts(selected, chargesToSave, includeRent);
    if (nextTotalCents <= 0) {
      setError("Add at least one charge or include lease rent before saving this billing.");
      return;
    }
    if (nextTotalCents < paidCents) {
      setError(
        `The billing total cannot be less than the ${precisePesoFormat.format(paidCents / 100)} in remaining confirmed payments.`,
      );
      return;
    }
    const newPaymentAmount = editPaymentReceived
      ? Number(editPaymentAmount || 0)
      : 0;
    const remainingCents = nextTotalCents - paidCents;
    const newPaymentCents = Math.round(newPaymentAmount * 100);
    if (editPaymentReceived && (!Number.isFinite(newPaymentAmount) || newPaymentAmount <= 0)) {
      setError("Enter an amount above zero for the payment received.");
      return;
    }
    if (
      editStatus === "partially_paid" &&
      !(paidCents > 0 && paidCents < nextTotalCents) &&
      !(paidCents + newPaymentCents > 0 && paidCents + newPaymentCents < nextTotalCents)
    ) {
      setError(
        "Partial status requires an approved amount greater than zero and below the total due.",
      );
      return;
    }
    if (newPaymentCents > remainingCents) {
      setError("The payment amount cannot be greater than the remaining billing balance.");
      return;
    }
    if (editPaymentReceived && editPaymentMethod === "security_deposit_credit" && newPaymentAmount > editCreditLimit) {
      setError("Security deposit credit cannot exceed the available deposit or unpaid rent.");
      return;
    }
    if (directPaymentMethod !== "none" && !directPaymentDate) {
      setError("Choose the direct payment date.");
      return;
    }
    if (directPaymentMethod !== "none" && editStatus !== "paid") {
      setError("Select Paid to record a direct payment.");
      return;
    }
    if (editPaymentReceived && directPaymentMethod !== "none") {
      setError("Choose either Payment Received or Record Paid Directly.");
      return;
    }
    if (editStatus === "void" && paidCents < nextTotalCents) {
      setError("Only a fully paid billing can be voided.");
      return;
    }
    const normalizeDate = (value) => String(value || "").slice(0, 10);
    const normalizeCharges = (charges) =>
      (charges || [])
        .filter(
          (item) =>
            String(item.description || "").trim() ||
            String(item.amount ?? "").trim(),
        )
        .map((item) => ({
          description: String(item.description || "").trim(),
          type: String(item.type || "other").toLowerCase(),
          amountCents: Math.round(Number(item.amount || 0) * 100),
        }));
    const formChanges =
      normalizeDate(form.get("issuedDate")) !==
        normalizeDate(selected.issuedDate) ||
      normalizeDate(form.get("dueDate")) !== normalizeDate(selected.dueDate) ||
      String(form.get("notes") || "").trim() !==
        String(selected.notes || "").trim() || coverageChanged;
    const chargeChanges =
      JSON.stringify(normalizeCharges(chargesToSave)) !==
      JSON.stringify(normalizeCharges(selected.charges));
    const billingChanges =
      includeRent !== (selected.type === "rent") || chargeChanges;
    const paymentChanges =
      (editPaymentReceived && newPaymentAmount > 0) ||
      directPaymentMethod !== "none";
    const statusChanges = editStatus === "void" && selected.status !== "void";

    if (!formChanges && !billingChanges && !paymentChanges && !statusChanges) {
      setError("No changes detected. Make a change before saving.");
      return;
    }

    const changes = [];
    if (hasLinkedPaymentsToVoid) changes.push(
      `Saving will void ${precisePesoFormat.format(voidedCents / 100)} in linked payments and recalculate the balance.`,
    );
    if (statusChanges) changes.push("Saving will void this billing.");
    if (paymentChanges) changes.push("Saving will also record a payment.");
    if (!(await confirm({
      title: `Save changes to ${selected.invoiceNumber}?`,
      message: changes.join("\n"),
      confirmLabel: "Save changes",
      warning: hasLinkedPaymentsToVoid || statusChanges,
    }))) return;
    setBusy(true);
    try {
      await api(`/api/admin/billings/${selected.id}`, {
        method: "PUT",
        body: JSON.stringify({
          issuedDate: form.get("issuedDate"),
          dueDate: form.get("dueDate"),
          coverageMonth: `${editCoverageMonth}-01`,
          notes: form.get("notes"),
          includeRent,
          status:
            editStatus === "void"
              ? "void"
              : directPaymentMethod !== "none" ? "paid" : null,
          directPaymentMethod,
          directPaymentDate:
            directPaymentMethod === "none" ? null : directPaymentDate,
          paymentAmount: editPaymentReceived ? newPaymentAmount : null,
          paymentMethod: editPaymentReceived ? editPaymentMethod : null,
          paymentDate: editPaymentReceived ? editPaymentDate : null,
          paymentReference: editPaymentReceived
            ? editPaymentReference.trim() || null
            : null,
          paymentDescription: editPaymentReceived && editPaymentMethod === "other"
            ? editPaymentDescription.trim() : null,
          charges: chargesToSave,
        }),
      });
      setEditPaymentReceived(false);
      setEditPaymentAmount("");
      setEditPaymentMethod("cash");
      setEditPaymentDate(today);
      setEditPaymentReference("");
      setDirectPaymentMethod("none");
      setDirectPaymentDate(today);
      const updatedRows = await load();
      const updated = updatedRows?.find((row) => String(row.id) === routeInvoiceId);
      if (updated && paymentReturnToDetails) setSelected(updated);
      if (!location.search || paymentReturnToDetails) setNextNotice(
        paymentReturnToDetails ? "view" : "list",
        updatedRows === null
          ? "Billing updated, but the billing list could not be refreshed."
          : "Billing updated.",
      );
      closeBillingView();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function deleteBilling(row) {
    setActionMenu(null);
    if (!(await confirm({
      title: `Delete billing ${row.invoiceNumber}?`,
      message: "Partially paid bills can only be deleted after their payments are voided. Deleting moves the billing out of the active list and keeps its payment and ledger history.",
      confirmLabel: "Delete billing",
      delayMs: 10_000,
      warning: true,
    }))) return;
    setError("");
    try {
      await api(`/api/admin/billings/${row.id}`, { method: "DELETE" });
      const message = `${row.invoiceNumber} deleted successfully.`;
      if (billingSection === "list") setNotice(message);
      else setNextNotice("list", message);
      setModal("");
      await load();
    } catch (e) {
      setError(e.message);
    }
  }
  const receiptPayment = selected?.payments?.find(payment => payment.status === "confirmed");
  if (
    modal === "view" ||
    modal === "edit" ||
    (modal === "payment" && paymentReturnToDetails)
  )
    return (
      <AdminFrame title={modal === "edit" ? "Edit Billing" : "Billing Details"}>
        <div className="mx-auto max-w-7xl p-5 sm:p-8">
          <div className="mb-6 flex flex-col items-stretch gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-stone-500">
                Billing {modal === "edit" ? "management" : "details"}
              </p>
              <h2 className="mt-1 text-2xl font-semibold">
                {selected?.invoiceNumber}
              </h2>
            </div>
            <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
              <button
                onClick={closeBillingView}
                className="col-span-2 whitespace-nowrap rounded-lg border px-3 py-2.5 text-sm sm:col-auto sm:px-4 sm:text-base"
              >
                ← &nbsp; {returnToPayments ? "Back to payments" : returnToLease ? "Back to lease" : "Back to billings"}
              </button>
              {modal === "view" && (
                <button
                  onClick={() => setModal("invoice")}
                  className="whitespace-nowrap rounded-lg border border-blue-600 px-3 py-2.5 text-sm text-blue-700 hover:bg-blue-50 sm:px-4 sm:text-base"
                >
                  View invoice
                </button>
              )}
              {modal === "view" &&
                !selected?.tenantDeleted &&
                selected?.status !== "void" && (
                <button
                  onClick={() => setModal("edit")}
                  className="whitespace-nowrap rounded-lg bg-blue-700 px-3 py-2.5 text-sm font-semibold text-white sm:px-4 sm:text-base"
                >
                  ✎ &nbsp; Edit billing
                </button>
              )}
            </div>
          </div>
          {notice && !paymentEdit && modal !== "payment" && (
            <p className="mb-4 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">
              {notice}
            </p>
          )}
          {error && !paymentEdit && (
            <p className="mb-4 rounded-xl bg-red-50 p-4 text-sm text-red-700">
              {error}
            </p>
          )}
          {modal === "view" ||
          (modal === "payment" && paymentReturnToDetails) ? (
            <>
              <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  [
                    "Tenant",
                    selected?.tenantName,
                    selected?.roomName || selected?.roomCode,
                  ],
                  [
                    "Coverage",
                    selected?.periodStart
                      ? `${fmtDate(selected.periodStart)} - ${fmtDate(selected.periodEnd)}`
                      : "—",
                    `Due ${fmtDate(selected?.dueDate)}`,
                  ],
                  [
                    "Total Due",
                    money(selected?.total),
                    `Paid ${money(selected?.amountPaid)}`,
                  ],
                  [
                    "Balance",
                    money(selected?.balance),
                    String(selected?.status || "").replaceAll("_", " "),
                  ],
                ].map(([label, value, sub]) => (
                  <section
                    key={label}
                    className="rounded-xl border bg-white p-5"
                  >
                    <p className="text-xs uppercase text-stone-500">{label}</p>
                    {label === "Tenant" && selected?.tenantId ? (
                      <Link
                        to={`/admin/tenants?tenant=${encodeURIComponent(selected.tenantId)}&view=profile&from=billings`}
                        state={{ adminPrevious: true }}
                        className="mt-1 block text-xl font-semibold text-blue-700 hover:underline"
                      >
                        {value}
                      </Link>
                    ) : (
                      <p className="mt-1 text-xl font-semibold">{value}</p>
                    )}
                    <p className="mt-1 text-sm text-stone-500">{sub}</p>
                  </section>
                ))}
              </div>
              <section className="mb-6 overflow-hidden rounded-xl border bg-white">
                <h3 className="border-b p-5 font-semibold">Billed Items</h3>
                <div className="flex justify-between border-b bg-stone-50 px-5 py-3 text-xs uppercase text-stone-500">
                  <span>Description</span>
                  <span>Amount</span>
                </div>
                <div className="border-b px-5 py-4">
                  <span className="text-stone-500">Lease: </span>
                  <Link
                    to={
                      "/admin/leases?lease=" +
                      encodeURIComponent(selected?.leaseId) +
                      "&view=detail"
                    }
                    state={{ adminPrevious: true }}
                    className="font-medium text-blue-700 hover:underline"
                  >
                    {selected?.leaseNumber || selected?.leaseId}
                  </Link>
                </div>
                {Number(
                  selected?.rentDue ||
                    selected?.monthlyRent ||
                    (selected?.type === "rent"
                      ? invoiceLease?.monthlyRent
                      : 0) ||
                    0,
                ) > 0 && (
                  <div className="flex justify-between border-b px-5 py-4">
                    <span>Monthly Rent</span>
                    <strong>
                      ₱
                      {Number(
                        selected.rentDue ||
                          selected.monthlyRent ||
                          invoiceLease?.monthlyRent ||
                          0,
                      ).toLocaleString("en-PH", { maximumFractionDigits: 2 })}
                    </strong>
                  </div>
                )}
                {(selected?.charges || []).map((charge, i) => (
                  <div
                    key={i}
                    className="flex justify-between border-b px-5 py-4"
                  >
                    <span>{charge.description}</span>
                    <strong>
                      ₱
                      {Number(charge.amount || 0).toLocaleString("en-PH", {
                        maximumFractionDigits: 2,
                      })}
                    </strong>
                  </div>
                ))}
                {selected?.notes && (
                  <p className="p-5 text-sm text-stone-600">{selected.notes}</p>
                )}
              </section>
              <section className="overflow-hidden rounded-xl border bg-white">
                <div className="flex items-center justify-between gap-2 border-b p-4 sm:gap-4 sm:p-5">
                  <h3 className="min-w-0 text-base font-semibold sm:text-lg">Connected Payments</h3>
                  {Number(selected?.balance) > 0 && !selected?.tenantDeleted && (
                    <button
                      onClick={() => {
                        setNotice("");
                        setError("");
                        setModal("payment");
                      }}
                      className="shrink-0 whitespace-nowrap rounded-lg bg-blue-700 px-2 py-2.5 text-xs font-semibold text-white hover:bg-blue-800 sm:px-4 sm:text-base"
                    >
                      ＋ Add payment
                    </button>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[900px] text-left text-sm">
                    <thead className="border-b bg-stone-50 text-xs uppercase text-stone-500">
                      <tr>
                        {[
                          "Payment",
                          "Source",
                          "Date",
                          "Method",
                          "Reference",
                          "Amount",
                          "Status",
                          "Actions",
                        ].map((x) => (
                          <th key={x} className="px-4 py-3">
                            {x}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {selected?.payments?.map((payment) => (
                        <tr key={payment.id}>
                          <td className="px-4 py-3 font-medium">
                            <button
                              onClick={() =>
                                navigate(
                                  `/admin/payments?paymentId=${encodeURIComponent(payment.id)}`,
                                )
                              }
                              className="text-left text-blue-700 hover:underline"
                            >
                              {paymentNumber({
                                ...payment,
                                paidAt: payment.paidAt,
                              })}
                            </button>
                          </td>
                          <td className="px-4 py-3">
                            <span className="whitespace-nowrap rounded bg-stone-100 px-2 py-1 text-xs">
                              {payment.source || "Staff-recorded"}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            {fmtDate(payment.paidAt)}
                          </td>
                          <td className="px-4 py-3 capitalize">
                            {String(payment.method || "").replaceAll("_", " ")}
                          </td>
                          <td className="px-4 py-3">
                            {payment.reference || "—"}
                          </td>
                          <td className="px-4 py-3 font-semibold">
                            {money(payment.amount)}
                          </td>
                          <td className="px-4 py-3">
                            <span className={`whitespace-nowrap rounded px-2 py-1 text-xs capitalize ${payment.status === "void" ? "bg-red-50 text-red-700" : payment.status === "confirmed" ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-600"}`}>
                              {payment.status === "void" ? "Voided" : payment.status?.replaceAll("_", " ")}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            {payment.status === "void" ? (
                              <button type="button" onClick={() => restoreConnectedPayment(payment)}
                                className="rounded border border-blue-600 px-3 py-1.5 text-blue-700">
                                Restore
                              </button>
                            ) : (
                                  <div className="flex gap-2">
                                <button
                                  type="button"
                                  onClick={() => startEditPayment(payment)}
                                  className="rounded border px-3 py-1.5"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => voidConnectedPayment(payment)}
                                  className="rounded border border-red-500 px-3 py-1.5 text-red-600"
                                >
                                  Void
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                      {!selected?.payments?.length && (
                        <tr>
                          <td
                            colSpan="8"
                            className="p-8 text-center text-stone-500"
                          >
                            No payment activity for this billing yet.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
              {selected?.id && <PromissoryNotes key={selected.id} billing={selected} today={today} />}
            </>
          ) : (
            <form
              onSubmit={editBilling}
              className="overflow-hidden rounded-xl border bg-white"
            >
              <section className="space-y-5 p-5 sm:p-7">
                <h3 className="text-xl font-semibold">Billing Details</h3>
                <div className="grid gap-5 sm:grid-cols-3">
                  <label className="text-sm font-medium sm:col-span-3">
                    Lease
                    <input
                      disabled
                      value={
                        String(selected?.tenantName || "") +
                        " — " +
                        String(selected?.roomName || selected?.roomCode || "")
                      }
                      className="mt-1.5 w-full rounded-lg border bg-stone-50 px-4 py-3 font-normal"
                    />
                    <span className="mt-1 block text-xs font-normal text-stone-500">
                      The lease cannot be changed after billing creation.
                    </span>
                  </label>
                  <label className="text-sm font-medium sm:col-span-3">
                    Billing Type
                    <select
                      value={includeRent ? "rent" : "charges"}
                      onChange={(e) =>
                        setIncludeRent(e.target.value === "rent")
                      }
                      className="mt-1.5 w-full rounded-lg border bg-white px-4 py-3 font-normal"
                    >
                      <option value="rent">
                        Lease rent and additional charges
                      </option>
                      <option value="charges" disabled={paidRentCannotBeRemoved}>
                        Additional charges only (no lease rent)
                      </option>
                    </select>
                    <span className="mt-1 block text-xs font-normal text-stone-500">
                      {includeRent
                        ? "Includes the monthly rent from the selected lease."
                        : "Creates a billing from additional charges only."}
                    </span>
                    {paidRentCannotBeRemoved && (
                      <span className="mt-1 block text-xs font-normal text-stone-500">
                        Rent has a confirmed payment on this bill. Keep rent and additional charges together; the remaining balance shows the unpaid charges.
                      </span>
                    )}
                  </label>
                  <label className="text-sm font-medium">
                    Billing Month *
                    <input name="coverageMonth" type="month" required
                      value={editCoverageMonth}
                      min={billingMonth(selected?.invoiceNumber, selected?.periodStart)}
                      onChange={(event) => setEditCoverageMonth(event.target.value)}
                      className="mt-1.5 w-full rounded-lg border bg-white px-4 py-3 font-semibold" />
                  </label>
                  <label className="text-sm font-medium">
                    Issued Date *
                    <input
                      name="issuedDate"
                      type="date"
                      required
                      defaultValue={String(selected?.issuedDate || today).slice(
                        0,
                        10,
                      )}
                      className="mt-1.5 w-full rounded-lg border px-4 py-3 font-normal"
                    />
                  </label>
                  <label className="text-sm font-medium">
                    Due Date *
                    <input
                      name="dueDate"
                      type="date"
                      required
                      defaultValue={String(selected?.dueDate || today).slice(
                        0,
                        10,
                      )}
                      className="mt-1.5 w-full rounded-lg border px-4 py-3 font-normal"
                    />
                  </label>
                  <label className="text-sm font-medium">
                    Status *
                    <select
                      value={editStatus}
                      onChange={(e) => {
                        const nextStatus = e.target.value;
                        setEditStatus(nextStatus);
                        if (nextStatus === "partially_paid")
                          setDirectPaymentMethod("none");
                        if (
                          nextStatus === "partially_paid" &&
                          !(selectedPaidTotal > 0 &&
                            selectedPaidTotal < editedBillingTotal) &&
                          editedBillingBalance > 0
                        ) {
                          setDirectPaymentMethod("none");
                          setEditPaymentReceived(true);
                        }
                      }}
                      className="mt-1.5 w-full rounded-lg border bg-white px-4 py-3 font-normal"
                    >
                      <option value="unpaid">Unpaid</option>
                      <option value="partially_paid">Partial</option>
                      <option value="paid">Paid</option>
                      <option value="void" disabled={!billingIsFullyPaid}>Void</option>
                    </select>
                    <span className="mt-1 block text-xs font-normal text-stone-500">
                      Paid and partial statuses must agree with approved
                      payments. Entering a payment below updates the status
                      automatically.
                    </span>
                    {partialStatusInvalid && (
                      <span className="mt-1 block text-xs font-normal text-red-600">
                        Partial status requires an approved amount greater than
                        zero and below the total due.
                      </span>
                    )}
                  </label>
                  <label className="text-sm font-medium">
                    Record Paid Directly
                    <select
                      value={directPaymentMethod}
                      onChange={(event) => {
                        const method = event.target.value;
                        setDirectPaymentMethod(method);
                        if (method !== "none") {
                          setEditStatus("paid");
                          setEditPaymentReceived(false);
                        }
                      }}
                      className="mt-1.5 w-full rounded-lg border bg-white px-4 py-3 font-normal"
                    >
                      <option value="none">
                        Do not create a payment record
                      </option>
                      <option value="cash">Cash</option>
                      <option value="direct_to_owner">Direct to Owner</option>
                    </select>
                    <span className="mt-1 block text-xs font-normal text-stone-500">
                      Cash or Direct to Owner records the entire remaining balance
                      and sets this billing to Paid. For a partial amount, use
                      Payment Received below.
                    </span>
                  </label>
                  {directPaymentMethod !== "none" && (
                    <>
                      <label className="text-sm font-medium">
                        Direct Payment Date *
                        <input
                          type="date"
                          value={directPaymentDate}
                          onChange={(event) =>
                            setDirectPaymentDate(event.target.value)
                          }
                          required
                          className="mt-1.5 w-full rounded-lg border px-4 py-3 font-normal"
                        />
                      </label>
                      <label className="text-sm font-medium">
                        Recorded by
              <PaymentRecorder />
                      </label>
                    </>
                  )}
                </div>
              </section>
              {selected?.payments?.length > 0 && (
                <section className="border-t p-5 sm:p-7">
                  <div className="mb-5 rounded-lg border border-blue-100 bg-blue-50 p-4 text-sm text-blue-700">
                    <strong className="block">Paid-billing correction</strong>
                    <span>
                      Existing payments stay unchanged. Billing status follows
                      confirmed payments, and the updated total cannot be below
                      money already received.
                    </span>
                  </div>
                  <div className="overflow-hidden rounded-xl border">
                    <div className="border-b p-5">
                      <h3 className="font-semibold">Connected Payments</h3>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[850px] text-left text-sm">
                        <thead className="border-b bg-stone-50 text-xs uppercase text-stone-500">
                          <tr>
                            {[
                              "Payment",
                              "Source",
                              "Date",
                              "Method",
                              "Reference",
                              "Amount",
                              "Status",
                              "Actions",
                            ].map((x) => (
                              <th key={x} className="px-4 py-3">
                                {x}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y">
                          {selected.payments.map((payment) => (
                            <tr key={payment.id}>
                              <td className="px-4 py-3 font-medium">
                                <button
                                  type="button"
                                  onClick={() =>
                                    navigate(
                                      `/admin/payments?paymentId=${encodeURIComponent(payment.id)}`,
                                    )
                                  }
                                  className="text-left text-blue-700 hover:underline"
                                >
                                  {paymentNumber(payment)}
                                </button>
                              </td>
                              <td className="px-4 py-3">
                                <span className="whitespace-nowrap rounded bg-stone-100 px-2 py-1 text-xs">
                                  {payment.source || "Staff-recorded"}
                                </span>
                              </td>
                              <td className="px-4 py-3">
                                {fmtDate(payment.paidAt)}
                              </td>
                              <td className="px-4 py-3 capitalize">
                                {String(payment.method || "").replaceAll(
                                  "_",
                                  " ",
                                )}
                              </td>
                              <td className="px-4 py-3">
                                {payment.reference || "—"}
                              </td>
                              <td className="px-4 py-3 font-semibold">
                                {money(payment.amount)}
                              </td>
                              <td className="px-4 py-3">
                                <span className={`whitespace-nowrap rounded px-2 py-1 text-xs capitalize ${payment.status === "void" ? "bg-red-50 text-red-700" : payment.status === "confirmed" ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-600"}`}>
                                  {payment.status === "void" ? "Voided" : payment.status?.replaceAll("_", " ")}
                                </span>
                              </td>
                              <td className="px-4 py-3">
                                {payment.status === "void" ? (
                                  <button type="button" onClick={() => restoreConnectedPayment(payment)}
                                    className="rounded border border-blue-600 px-3 py-1.5 text-blue-700">
                                    Restore
                                  </button>
                                ) : (
                                  <div className="flex gap-2">
                                    <button
                                      type="button"
                                      onClick={() => startEditPayment(payment)}
                                      className="rounded border px-3 py-1.5"
                                    >
                                      Edit
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        voidConnectedPayment(payment)
                                      }
                                      className="rounded border border-red-500 px-3 py-1.5 text-red-600"
                                    >
                                      Void
                                    </button>
                                  </div>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </section>
              )}
              <section className="border-t p-5 sm:p-7">
                <div className="mb-4 flex items-center justify-between gap-3">
                  <div>
                    <h3 className="font-semibold">Charges</h3>
                    <p className="text-sm text-stone-500">
                      {includeRent
                        ? "Monthly rent comes from the selected lease."
                        : "Only the additional charges below count toward this billing."}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setEditCharges((items) => [
                        ...items,
                        { description: "", type: "other", amount: "" },
                      ])
                    }
                    className="shrink-0 whitespace-nowrap rounded-lg border border-blue-600 px-3 py-2 text-sm text-blue-700 sm:px-4 sm:text-base"
                  >
                    ＋ Add Charge
                  </button>
                </div>
                <div className="mb-3 grid grid-cols-2 gap-3 rounded-xl border p-4 text-sm sm:grid-cols-4">
                  <div className="uppercase text-stone-500">
                    Monthly rent
                    <p className="mt-1 font-semibold normal-case text-stone-900">
                      {precisePesoFormat.format(editAmounts.rentCents / 100)}
                    </p>
                  </div>
                  <div className="uppercase text-stone-500">
                    Other charges
                    <p className="mt-1 font-semibold normal-case text-stone-900">
                      {precisePesoFormat.format(editAmounts.chargeCents / 100)}
                    </p>
                  </div>
                  <div className="uppercase text-stone-500">
                    Total due
                    <p className="mt-1 font-semibold normal-case text-blue-700">
                      {precisePesoFormat.format(editedBillingTotal)}
                    </p>
                  </div>
                  <div className="uppercase text-stone-500">
                    Remaining balance
                    <p className="mt-1 font-semibold normal-case text-blue-700">
                      {precisePesoFormat.format(editedBillingBalance)}
                    </p>
                  </div>
                </div>
                {editCharges.length === 0 ? (
                  <p className="p-8 text-center text-sm text-stone-500">
                    No additional charges.
                  </p>
                ) : (
                  editCharges.map((item, index) => (
                    <div
                      key={index}
                      className="mb-3 grid grid-cols-[minmax(0,1fr)_auto] gap-3 rounded-xl border p-4 sm:grid-cols-[1.3fr_.8fr_.8fr_auto]"
                    >
                      <p className="self-center text-sm font-medium sm:hidden">Charge {index + 1}</p>
                      <label className="col-span-2 min-w-0 text-sm sm:col-auto">
                        Description {item.type === "other" && "*"}
                        <input
                          value={item.description}
                          disabled={item.type !== "other" || item.lockedForPayment}
                          onChange={(e) =>
                            setEditCharges((list) =>
                              list.map((v, i) =>
                                i === index
                                  ? { ...v, description: e.target.value }
                                  : v,
                              ),
                            )
                          }
                          placeholder={
                            item.type === "other"
                              ? "Required for Other charges"
                              : "Optional description"
                          }
                          className="mt-1.5 w-full rounded-lg border px-3 py-2.5 disabled:cursor-not-allowed disabled:bg-stone-100 disabled:text-stone-500"
                        />
                      </label>
                      <label className="col-span-2 min-w-0 text-sm sm:col-auto">
                        Type
                        <select
                          value={item.type}
                          disabled={item.lockedForPayment}
                          onChange={(e) => {
                            const type = e.target.value;
                            setEditCharges((list) =>
                              list.map((v, i) =>
                                i === index
                                  ? {
                                      ...v,
                                      type,
                                      ...(type === "security_deposit"
                                        ? {
                                            amount: String(
                                              selected?.leaseMonthlyRent || 0,
                                            ),
                                          }
                                        : {}),
                                    }
                                  : v,
                              ),
                            );
                          }}
                          className="mt-1.5 w-full rounded-lg border bg-white px-3 py-2.5 disabled:cursor-not-allowed disabled:bg-stone-100 disabled:text-stone-500"
                        >
                          <option value="wifi">WiFi</option>
                          <option value="water">Water</option>
                          <option value="electric">Electric</option>
                          <option value="security_deposit" disabled={item.type !== "security_deposit" && (
                            editCharges.some((charge, i) => i !== index && charge.type === "security_deposit") ||
                            rows.some((billing) => String(billing.leaseId) === String(selected?.leaseId) &&
                              String(billing.id) !== String(selected?.id) &&
                              billing.charges?.some((charge) => charge.type === "security_deposit"))
                          )}>
                            Security Deposit
                          </option>
                          <option value="other">Other</option>
                        </select>
                      </label>
                      <label className="col-span-2 min-w-0 text-sm sm:col-auto">
                        Amount
                        <div className="mt-1.5 flex overflow-hidden rounded-lg border">
                          <span className="grid w-11 shrink-0 place-items-center border-r text-stone-500">
                            ₱
                          </span>
                          <input
                            type="number"
                            min="0"
                            max={item.type === "security_deposit" ? Number(selected?.leaseMonthlyRent || 0) : undefined}
                            step="0.01"
                            value={item.amount}
                            disabled={item.lockedForPayment}
                            className="min-w-0 flex-1 px-3 py-2.5 outline-none disabled:cursor-not-allowed disabled:bg-stone-100 disabled:text-stone-500"
                            onChange={(e) =>
                              setEditCharges((list) =>
                                list.map((v, i) =>
                                  i === index
                                    ? { ...v, amount: v.type === "security_deposit" && Number(e.target.value) > Number(selected?.leaseMonthlyRent || 0)
                                        ? String(selected?.leaseMonthlyRent || 0) : e.target.value }
                                    : v,
                                ),
                              )
                            }
                          />
                        </div>
                      </label>
                      <button
                        type="button"
                        disabled={item.type === "security_deposit" && item.lockedForPayment}
                        title={item.type === "security_deposit" && item.lockedForPayment
                          ? "Security deposit is locked after a linked payment"
                          : item.lockedForPayment ? "Remove this charge and void its linked payments" : "Remove charge"}
                        onClick={() => removeBillingCharge(index)}
                        aria-label="Remove charge"
                        className="col-start-2 row-start-1 grid size-10 justify-self-end place-items-center rounded-lg border border-red-300 text-red-600 disabled:cursor-not-allowed disabled:border-stone-200 disabled:text-stone-300 sm:col-auto sm:row-auto sm:mt-6"
                      >
                        <X size={17} />
                      </button>
                      {item.lockedForPayment && (
                        <p className="col-span-2 text-xs text-stone-500 sm:col-span-4">
                          {item.type === "security_deposit"
                            ? "This security deposit charge is locked because a payment is linked to it."
                            : Number(item.paidAmount) > 0
                            ? `${precisePesoFormat.format(item.paidAmount)} has been paid toward this charge. Saving its removal voids the linked payments.`
                            : "A recorded payment has no item details. Saving this removal voids that payment."}
                        </p>
                      )}
                    </div>
                  ))
                )}
              </section>
              {editedBillingBalance > 0 && (
                <section className="border-t p-5 sm:p-7">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <h3 className="font-semibold">Payment Received</h3>
                      <p className="mt-1 text-sm text-stone-500">
                        Turn on to record a partial or full payment against the
                        remaining balance of {precisePesoFormat.format(editedBillingBalance)}.
                        Billing status updates automatically.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={editPaymentReceived}
                      aria-label="Record payment received"
                      onClick={() => {
                        setEditPaymentReceived((value) => !value);
                        setDirectPaymentMethod("none");
                      }}
                      className={`relative mt-1 h-6 w-11 shrink-0 rounded-full transition ${editPaymentReceived ? "bg-blue-600" : "bg-stone-300"}`}
                    >
                      <span
                        className={`absolute top-1 size-4 rounded-full bg-white transition ${editPaymentReceived ? "left-6" : "left-1"}`}
                      />
                    </button>
                  </div>
                  {editPaymentReceived && (
                    <div className="mt-5 grid gap-4 sm:grid-cols-2">
                      <label className="text-sm font-medium">
                        Amount Paid *
                        <div className="mt-1.5 flex overflow-hidden rounded-lg border">
                          <span className="grid w-11 shrink-0 place-items-center border-r text-stone-500">
                            ₱
                          </span>
                          <input
                            type="number"
                            min="0.01"
                            max={editPaymentMethod === "security_deposit_credit" ? editCreditLimit : editedBillingBalance}
                            step="0.01"
                            value={editPaymentAmount}
                            onChange={(event) =>
                              setEditPaymentAmount(editPaymentMethod === "security_deposit_credit" && Number(event.target.value) > editCreditLimit
                                ? String(editCreditLimit) : event.target.value)
                            }
                            required
                            className="min-w-0 flex-1 px-3 py-2.5 outline-none"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setEditPaymentAmount(
                                String(editPaymentMethod === "security_deposit_credit" ? editCreditLimit : editedBillingBalance),
                              )
                            }
                            className="border-l border-blue-600 px-3 font-medium text-blue-700"
                          >
                            Full Balance
                          </button>
                        </div>
                        <span className="mt-1 block text-xs font-normal text-stone-500">
                          Enter less than the balance for a partial payment.
                        </span>
                      </label>
                      <label className="text-sm font-medium">
                        Payment Method *
                        <select
                          value={editPaymentMethod}
                          onChange={(event) => {
                            setEditPaymentMethod(event.target.value);
                            if (event.target.value === "security_deposit_credit")
                              setEditPaymentAmount(String(editCreditLimit));
                          }}
                          className="mt-1.5 w-full rounded-lg border bg-white px-4 py-3 font-normal"
                        >
                          <option value="cash">Cash</option>
                          <option value="bank_transfer">Bank Transfer</option>
                          <option value="gcash">GCash</option>
                          <option value="maya">Maya</option>
                          <option value="cheque">Cheque</option>
                          <option value="direct_to_owner">Direct to Owner</option>
                          <option value="other">Other</option>
                          <option value="security_deposit_credit" disabled={!editCreditLimit}>
                            {editCreditLimit ? "Security Deposit" : "Security Deposit (not available on this lease)"}
                          </option>
                        </select>
                      </label>
                      <label className="text-sm font-medium">
                        Payment Date *
                        <input
                          type="date"
                          value={editPaymentDate}
                          onChange={(event) =>
                            setEditPaymentDate(event.target.value)
                          }
                          required
                          className="mt-1.5 w-full rounded-lg border px-4 py-3 font-normal"
                        />
                      </label>
                      <label className="text-sm font-medium">
                        Recorded by
              <PaymentRecorder />
                      </label>
                      <label className="text-sm font-medium">
                        Reference Number{editReferenceRequired && " *"}
                        <input
                          value={editPaymentReference}
                          onChange={(event) =>
                            setEditPaymentReference(event.target.value)
                          }
                          required={editReferenceRequired}
                          maxLength={200}
                          className="mt-1.5 w-full rounded-lg border px-4 py-3 font-normal"
                        />
                      </label>
                      {editPaymentMethod === "other" && (
                        <label className="text-sm font-medium">
                          Description *
                          <input value={editPaymentDescription} onChange={(event) => setEditPaymentDescription(event.target.value)}
                            required maxLength={255} className="mt-1.5 w-full rounded-lg border px-4 py-3 font-normal" />
                        </label>
                      )}
                    </div>
                  )}
                </section>
              )}
              <section className="border-t p-5 sm:p-7">
                <label className="block text-sm font-medium">
                  Notes
                  <textarea
                    name="notes"
                    rows="4"
                    defaultValue={selected?.notes || ""}
                    className="mt-1.5 w-full rounded-lg border p-3 font-normal"
                  />
                </label>
              </section>
              <div className="flex items-center gap-2 border-t bg-stone-50/50 p-3 sm:justify-between sm:gap-3 sm:p-5">
                <button
                  type="button"
                  onClick={() => deleteBilling(selected)}
                  className="shrink-0 whitespace-nowrap rounded-lg border border-red-500 px-2 py-2.5 text-xs text-red-600 sm:px-4 sm:text-base"
                >
                  Delete billing
                </button>
                <div className="ml-auto flex items-center gap-2 sm:gap-3">
                  <button
                    type="button"
                    onClick={() => setModal("view")}
                    className="whitespace-nowrap rounded-lg border px-2 py-2.5 text-xs sm:px-4 sm:text-base"
                  >
                    Cancel
                  </button>
                  <button
                    disabled={busy}
                    className="whitespace-nowrap rounded-lg bg-blue-700 px-2 py-2.5 text-xs font-semibold text-white sm:px-5 sm:text-base"
                  >
                    {busy ? "Saving…" : "▣  Save Billing"}
                  </button>
                </div>
              </div>
            </form>
          )}
          <PaymentEditDialog
            key={paymentEdit?.id}
            payment={paymentEdit}
            onClose={() => setPaymentEdit(null)}
            onSubmit={savePaymentEdit}
            error={error}
            busy={busy}
          />
          {modal === "payment" && paymentReturnToDetails && (
            <BillingPaymentDialog
              selected={selected}
              onSaved={onBillingPaymentSaved}
              onClose={closeBillingView}
              today={today}
            />
          )}
        </div>
      </AdminFrame>
    );
  if (modal === "create")
    return (
      <AdminFrame title="Create Billing">
        <div className="mx-auto max-w-7xl p-5 sm:p-8">
          <div className="mb-6 flex items-end justify-between gap-4">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-stone-500">
                Billing management
              </p>
              <h2 className="mt-1 text-2xl font-semibold">Create Billing</h2>
            </div>
            <button
              onClick={closeBillingView}
              className="rounded-lg border px-4 py-3 text-sm font-medium text-stone-600 hover:bg-stone-50"
            >
              ← &nbsp; {returnToLease ? "Back to lease" : "Back to billings"}
            </button>
          </div>
          {error && (
            <p className="mb-4 rounded-xl bg-red-50 p-4 text-sm text-red-700">
              {error}
            </p>
          )}
          <form
            onSubmit={create}
            className="overflow-hidden rounded-xl border border-stone-200 bg-white"
          >
            <div className="space-y-8 p-5 sm:p-7">
              <section>
                <h3 className="mb-5 text-xl font-semibold">Billing Details</h3>
                <div className="grid gap-5 sm:grid-cols-2">
                  <label className="text-sm font-medium sm:col-span-2">
                    Lease *
                    <select
                      name="leaseId"
                      required
                      value={selectedLeaseId}
                      onChange={(e) => {
                        setSelectedLeaseId(e.target.value);
                        setChosenBillingMonth("");
                      }}
                      className="mt-1.5 w-full rounded-lg border bg-white px-4 py-3 font-normal"
                    >
                      <option value="" disabled>
                        Select an active lease
                      </option>
                      {leases
                        .filter((item) => item.status === "active")
                        .map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.tenantName} · {item.roomName || item.roomCode}{" "}
                            · {money(item.monthlyRent)} / month
                          </option>
                        ))}
                    </select>
                  </label>
                  <label className="text-sm font-medium sm:col-span-2">
                    Billing Type *
                    <select
                      value={includeRent ? "rent" : "charges"}
                      onChange={(e) =>
                        setIncludeRent(e.target.value === "rent")
                      }
                      className="mt-1.5 w-full rounded-lg border bg-white px-4 py-3 font-normal"
                    >
                      <option value="rent">
                        Lease rent and additional charges
                      </option>
                      <option value="charges">
                        Additional charges only (no lease rent)
                      </option>
                    </select>
                    <span className="mt-1 block text-xs font-normal text-stone-500">
                      {includeRent
                        ? "Includes monthly rent from the selected lease."
                        : "Creates a billing from additional charges only."}
                    </span>
                  </label>
                  <label className="text-sm font-medium">
                    Billing Month *
                    <input name="coverageMonth" type="month" required
                      value={createBillingMonth}
                      min={selectedLease?.startDate?.slice(0, 7)}
                      disabled={!selectedLease}
                      onChange={(event) => setChosenBillingMonth(event.target.value)}
                      className="mt-1.5 w-full rounded-lg border bg-white px-4 py-3 font-semibold disabled:bg-stone-50" />
                  </label>
                  <label className="text-sm font-medium">
                    Issued Date *
                    <input
                      name="issuedDate"
                      type="date"
                      required
                      defaultValue={today}
                      className="mt-1.5 w-full rounded-lg border px-4 py-3 font-normal"
                    />
                  </label>
                  <label className="text-sm font-medium">
                    Due Date *
                    <input
                      name="dueDate"
                      type="date"
                      required
                      defaultValue={today}
                      className="mt-1.5 w-full rounded-lg border px-4 py-3 font-normal"
                    />
                  </label>
                  <label className="text-sm font-medium">
                    Status *
                    <select
                      name="status"
                      defaultValue="unpaid"
                      className="mt-1.5 w-full rounded-lg border bg-white px-4 py-3 font-normal"
                    >
                      <option value="unpaid">Unpaid</option>
                      <option value="partially_paid">Partially paid</option>
                      <option value="paid">Paid</option>
                    </select>
                    <span className="mt-1 block text-xs font-normal text-stone-500">
                      Turn on Payment Received below to record a partial or full
                      payment.
                    </span>
                  </label>
                </div>
              </section>
              <section className="border-t pt-6">
                <div className="flex items-center justify-between gap-2 sm:gap-4">
                  <div className="min-w-0">
                    <h3 className="font-semibold">Charges</h3>
                    <p className="mt-1 text-sm text-stone-500">
                      Monthly rent comes from the selected lease.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setCharges((items) => [
                        ...items,
                        { description: "", type: "other", amount: "" },
                      ])
                    }
                    className="shrink-0 whitespace-nowrap rounded-lg border border-blue-600 px-3 py-2.5 text-sm font-medium text-blue-700 sm:px-4 sm:text-base"
                  >
                    <Plus className="mr-2 inline" size={16} />
                    Add Charge
                  </button>
                </div>
                <div className="mt-4 grid grid-cols-3 gap-4 rounded-xl border p-4 text-sm">
                  <div>
                    <p className="text-xs uppercase text-stone-500">
                      Monthly rent
                    </p>
                    <p className="mt-1 font-semibold">
                      {money(includeRent ? monthlyRent : 0)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs uppercase text-stone-500">
                      Other charges
                    </p>
                    <p className="mt-1 font-semibold">{money(chargesTotal)}</p>
                  </div>
                  <div>
                    <p className="text-xs uppercase text-stone-500">
                      Total due
                    </p>
                    <p className="mt-1 font-semibold text-blue-700">
                      {money((includeRent ? monthlyRent : 0) + chargesTotal)}
                    </p>
                  </div>
                </div>
                <div className="mt-3 space-y-3">
                  {charges.map((item, index) => (
                    <div
                      key={index}
                      className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 rounded-xl border p-4 sm:grid-cols-[1.3fr_.8fr_.8fr_auto]"
                    >
                      <p className="self-center text-sm font-medium sm:hidden">Charge {index + 1}</p>
                      <label className="col-span-2 min-w-0 text-sm sm:col-auto">
                        Description {item.type === "other" && "*"}
                        <input
                          value={item.description}
                          disabled={item.type !== "other"}
                          onChange={(e) =>
                            setCharges((list) =>
                              list.map((charge, i) =>
                                i === index
                                  ? { ...charge, description: e.target.value }
                                  : charge,
                              ),
                            )
                          }
                          placeholder={
                            item.type === "other"
                              ? "Required for Other charges"
                              : "Optional description"
                          }
                          className="mt-1.5 w-full rounded-lg border px-3 py-2.5 disabled:cursor-not-allowed disabled:bg-stone-100 disabled:text-stone-500"
                        />
                      </label>
                      <label className="col-span-2 min-w-0 text-sm sm:col-auto">
                        Type
                        <select
                          value={item.type}
                          onChange={(e) => {
                            const type = e.target.value;
                            setCharges((list) =>
                              list.map((charge, i) =>
                                i === index
                                  ? {
                                      ...charge,
                                      type,
                                      ...(type === "security_deposit"
                                        ? {
                                            amount: String(
                                              selectedLease?.monthlyRent || 0,
                                            ),
                                          }
                                        : {}),
                                    }
                                  : charge,
                              ),
                            );
                          }}
                          className="mt-1.5 w-full rounded-lg border bg-white px-3 py-2.5"
                        >
                          <option value="wifi">WiFi</option>
                          <option value="water">Water</option>
                          <option value="electric">Electric</option>
                          <option value="security_deposit" disabled={item.type !== "security_deposit" && (
                            charges.some((charge, i) => i !== index && charge.type === "security_deposit") ||
                            rows.some((billing) => String(billing.leaseId) === String(selectedLeaseId) &&
                              billing.charges?.some((charge) => charge.type === "security_deposit"))
                          )}>
                            Security Deposit
                          </option>
                          <option value="other">Other</option>
                        </select>
                      </label>
                      <label className="col-span-2 min-w-0 text-sm sm:col-auto">
                        Amount
                        <div className="mt-1.5 flex overflow-hidden rounded-lg border">
                          <span className="grid w-11 shrink-0 place-items-center border-r text-stone-500">
                            ₱
                          </span>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={item.amount}
                            disabled={item.type === "security_deposit"}
                            className="min-w-0 flex-1 px-3 py-2.5 outline-none disabled:cursor-not-allowed disabled:bg-stone-100 disabled:text-stone-500"
                            onChange={(e) =>
                              setCharges((list) =>
                                list.map((charge, i) =>
                                  i === index
                                    ? { ...charge, amount: e.target.value }
                                    : charge,
                                ),
                              )
                            }
                          />
                        </div>
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          setCharges((list) =>
                            list.filter((_, i) => i !== index),
                          )
                        }
                        aria-label="Remove charge"
                        className="col-start-2 row-start-1 grid size-10 justify-self-end place-items-center rounded-lg border border-red-300 text-red-600 sm:col-auto sm:row-auto sm:mt-6"
                      >
                        <X size={17} />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
              <section className="flex items-start justify-between border-t pt-6">
                <div>
                  <h3 className="font-semibold">Payment Received</h3>
                  <p className="mt-1 text-sm text-stone-500">
                    Turn on to record a partial or full payment collected with
                    this billing.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label="Payment received"
                  aria-checked={paymentReceived}
                  title={paymentReceived ? "On" : "Off"}
                  onClick={() => {
                    setCreatePaymentMethod("cash");
                    setPaymentReceived((value) => !value);
                  }}
                  className={`relative h-7 w-12 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 ${paymentReceived ? "bg-blue-600" : "bg-stone-300"}`}
                >
                  <span
                    className={`pointer-events-none absolute left-0.5 top-1 size-5 rounded-full bg-white shadow transition-transform ${paymentReceived ? "translate-x-5" : "translate-x-0"}`}
                  />
                </button>
              </section>
              {paymentReceived && (
                <div className="grid gap-4 rounded-xl bg-stone-50 p-4 sm:grid-cols-2">
                  <label className="text-sm">
                    Amount received
                    <div className="mt-1.5 flex overflow-hidden rounded-lg border">
                      <span className="grid w-11 shrink-0 place-items-center border-r text-stone-500">
                        ₱
                      </span>
                      <input
                        name="paymentAmount"
                        type="number"
                        min="0.01"
                        max={createPaymentMethod === "security_deposit_credit" ? createCreditLimit : undefined}
                        step="0.01"
                        value={createPaymentAmount}
                        onChange={(event) => setCreatePaymentAmount(createPaymentMethod === "security_deposit_credit" && Number(event.target.value) > createCreditLimit
                          ? String(createCreditLimit) : event.target.value)}
                        required
                        className="min-w-0 flex-1 px-3 py-2.5 outline-none"
                      />
                    </div>
                  </label>
                  <label className="text-sm">
                    Payment method
                    <select
                      name="paymentMethod"
                      value={createPaymentMethod}
                      onChange={(event) => {
                        setCreatePaymentMethod(event.target.value);
                        if (event.target.value === "security_deposit_credit")
                          setCreatePaymentAmount(String(createCreditLimit));
                      }}
                      className="mt-1.5 w-full rounded-lg border bg-white px-3 py-2.5"
                    >
                      <option value="cash">Cash</option>
                      <option value="bank_transfer">Bank Transfer</option>
                      <option value="gcash">GCash</option>
                      <option value="maya">Maya</option>
                      <option value="cheque">Cheque</option>
                      <option value="direct_to_owner">Direct to Owner</option>
                      <option value="other">Other</option>
                      <option value="security_deposit_credit" disabled={!createCreditLimit}>
                        {createCreditLimit ? "Security Deposit" : "Security Deposit (not available on this lease)"}
                      </option>
                    </select>
                  </label>
                  <label className="text-sm">
                    Recorded by
              <PaymentRecorder />
                  </label>
                  <label className="text-sm">
                    Payment date
                    <input
                      name="paidDate"
                      type="date"
                      defaultValue={today}
                      className="mt-1.5 w-full rounded-lg border px-3 py-2.5"
                    />
                  </label>
                  <label className="text-sm">
                    Reference number{createReferenceRequired && " *"}
                    <input
                      name="paymentReference"
                      required={createReferenceRequired}
                      maxLength={200}
                      className="mt-1.5 w-full rounded-lg border px-3 py-2.5"
                    />
                  </label>
                  {createPaymentMethod === "other" && (
                    <label className="text-sm">
                      Description *
                      <input name="paymentDescription" required maxLength={255}
                        className="mt-1.5 w-full rounded-lg border px-3 py-2.5" />
                    </label>
                  )}
                </div>
              )}
              <section className="border-t pt-6">
                <label className="block text-sm font-medium">
                  Notes
                  <textarea
                    name="notes"
                    rows="4"
                    className="mt-1.5 w-full rounded-lg border p-3 font-normal"
                  />
                </label>
              </section>
            </div>
            <div className="flex justify-end gap-2 border-t bg-stone-50/50 p-3 sm:gap-3 sm:p-5">
              <button
                type="button"
                onClick={() => setModal("")}
                className="whitespace-nowrap rounded-lg border px-3 py-2.5 text-sm sm:px-4 sm:text-base"
              >
                Cancel
              </button>
              <button
                disabled={busy}
                className="whitespace-nowrap rounded-lg bg-blue-700 px-3 py-2.5 text-sm font-semibold text-white disabled:opacity-50 sm:px-5 sm:text-base"
              >
                {busy ? "Saving…" : "▣  Save Billing"}
              </button>
            </div>
          </form>
        </div>
      </AdminFrame>
    );
  return (
    <AdminFrame title="Billings">
      <div className="mx-auto max-w-7xl p-5 sm:p-8">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-semibold">Billings</h2>
            <p className="mt-1 text-sm text-stone-500">
              Invoices, balances, and payments across all leases.
            </p>
          </div>
          <button
            onClick={() => startCreateBilling()}
            className="rounded-lg bg-blue-700 px-4 py-3 text-sm font-semibold text-white hover:bg-blue-800"
          >
            <Plus className="mr-2 inline" size={16} />
            Create Billing
          </button>
        </div>
        {notice && !modal && (
          <p className="mb-4 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">
            {notice}
          </p>
        )}
        {error && !modal && (
          <p className="mb-4 rounded-xl bg-red-50 p-4 text-sm text-red-700">
            {error}
          </p>
        )}
        <section className="mb-5 flex flex-wrap items-end gap-4 rounded-xl border border-stone-200 bg-white p-5">
          <label className="text-sm font-medium">
            Billing month
            <input
              type="month"
              value={period}
              onChange={(e) => changeListSection({ period: e.target.value, page: 0 })}
              className="mt-1.5 block rounded-lg border bg-white px-3 py-2.5"
            />
          </label>
          <label className="text-sm font-medium">
            Status
            <select
              value={status}
              onChange={(e) => changeListSection({ status: e.target.value, page: 0 })}
              className="mt-1.5 block rounded-lg border bg-white px-3 py-2.5"
            >
              <option value="all">All</option>
              <option value="unpaid">Unpaid</option>
              <option value="partially_paid">Partially paid</option>
              <option value="paid">Paid</option>
              <option value="overdue">Overdue</option>
            </select>
          </label>
        </section>
        <section className="overflow-hidden rounded-xl border border-stone-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4">
            <div className="flex items-center gap-2 rounded-lg border px-3 py-2">
              <Search size={15} className="text-stone-400" />
              <input
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(0);
                }}
                placeholder="Search by tenant or room…"
                className="w-56 text-sm outline-none"
              />
            </div>
            <label className="flex items-center gap-2 text-sm text-stone-500">
              Show
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(0);
                }}
                className="rounded-lg border border-stone-200 bg-white px-3 py-2 text-sm text-stone-700"
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
              </select>
            </label>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1050px] text-left text-sm">
              <colgroup>
                {[9, 9, 14, 15, 8, 8, 8, 9, 10, 10].map((width, index) => (
                  <col key={index} style={{ width: `${width}%` }} />
                ))}
              </colgroup>
              <thead className="border-b bg-stone-50 text-xs uppercase text-stone-500">
                <tr>
                  {[
                    "Billing ID",
                    "Tenant",
                    "Room",
                    "Coverage",
                    "Rent due",
                    "Other due",
                    "Total due",
                    "Due date",
                    "Status",
                    "Actions",
                  ].map((x) => (
                    <th key={x} className="px-4 py-3">
                      {x}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y">
                {visibleBillings.map((row) => (
                  <tr key={row.id} className="hover:bg-stone-50">
                    <td className="w-36 min-w-[132px] px-4 py-4">
                      <button
                        onClick={() => openBilling(row, "view")}
                        className="text-left font-medium text-blue-700 hover:underline"
                      >
                        <span className="block whitespace-nowrap">
                          {row.invoiceNumber.slice(
                            0,
                            row.invoiceNumber.lastIndexOf("-") + 1,
                          )}
                        </span>
                        <span className="block whitespace-nowrap">
                          {row.invoiceNumber.slice(
                            row.invoiceNumber.lastIndexOf("-") + 1,
                          )}
                        </span>
                      </button>
                    </td>
                    <td className="px-4 py-4">
                      <button
                        disabled={!row.tenantId}
                        onClick={() =>
                          navigate(
                            `/admin/tenants?tenant=${encodeURIComponent(row.tenantId)}&view=profile&from=billings`,
                          )
                        }
                        className="text-left text-blue-700 hover:underline disabled:text-stone-900"
                      >
                        {row.tenantName || "—"}
                      </button>
                    </td>
                    <td className="px-4 py-4">
                      {row.roomName || row.roomCode}
                    </td>
                    <td className="px-4 py-4">
                      {row.periodStart ? (
                        <>
                          <span>{fmtDate(row.periodStart)} - {fmtDate(row.periodEnd)}</span>
                        </>
                      ) : "-"}
                    </td>
                    <td className="px-4 py-4">
                      {money(
                        row.rentDue ?? (row.type === "rent" ? row.total : 0),
                      )}
                    </td>
                    <td className="px-4 py-4">
                      {money(
                        row.otherDue ??
                          Math.max(
                            0,
                            Number(row.total || 0) -
                              Number(
                                row.rentDue ??
                                  (row.type === "rent" ? row.total : 0),
                              ),
                          ),
                      )}
                    </td>
                    <td className="px-4 py-4 font-semibold">
                      {money(row.total)}
                    </td>
                    <td className="px-4 py-4">{fmtDate(row.dueDate)}</td>
                    <td className="min-w-[118px] whitespace-nowrap px-4 py-4">
                      <span
                        className={`whitespace-nowrap rounded-full px-2.5 py-1 text-xs capitalize ${row.status === "paid" ? "bg-emerald-50 text-emerald-700" : row.status === "overdue" ? "bg-red-50 text-red-700" : "bg-stone-100 text-stone-600"}`}
                      >
                        {String(row.status).replaceAll("_", " ")}
                      </span>
                    </td>
                    <td className="px-4 py-4">
                      <button
                        data-billing-actions
                        onClick={(event) => {
                          const rect =
                            event.currentTarget.getBoundingClientRect();
                          setSelected(row);
                          setActionMenu({
                            id: row.id,
                            top: Math.min(
                              rect.bottom + 6,
                              window.innerHeight - 190,
                            ),
                            left: Math.max(8, rect.right - 160),
                          });
                        }}
                        className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border px-3 py-2 text-sm"
                      >
                        Actions
                        <ChevronDown size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {filtered.length === 0 && (
              <p className="p-10 text-center text-sm text-stone-500">
                No billings match these filters.
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-sm text-stone-500">
            <span>
              Showing {filtered.length === 0 ? 0 : page * pageSize + 1} to{" "}
              {Math.min((page + 1) * pageSize, filtered.length)} of{" "}
              {filtered.length} entries
            </span>
            <div className="flex items-center gap-2">
              <button
                disabled={page === 0}
                onClick={() => changeListSection({ page: page - 1 })}
                className="rounded-md border px-3 py-2 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Previous
              </button>
              <span>
                {page + 1} / {pageCount}
              </span>
              <button
                disabled={page + 1 >= pageCount}
                onClick={() => changeListSection({ page: page + 1 })}
                className="rounded-md border px-3 py-2 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </section>
      </div>
      {actionMenu &&
        selected &&
        createPortal(
          <div
            data-billing-actions
            style={{
              position: "fixed",
              top: actionMenu.top,
              left: actionMenu.left,
              zIndex: 1000,
            }}
            className="grid min-w-40 rounded-xl border border-stone-200 bg-white py-0.5 text-sm shadow-xl"
          >
            <button
              onClick={() => openBilling(selected, "view")}
              className="px-4 py-2 text-left hover:bg-stone-50"
            >
              View
            </button>
            {!selected.tenantDeleted && (
              <>
                <button
                  onClick={() => openBilling(selected, "edit")}
                  className="px-4 py-2 text-left hover:bg-stone-50"
                >
                  Edit
                </button>
                <button
                  disabled={Number(selected.balance) <= 0}
                  onClick={() => {
                    setNotice("");
                    setError("");
                    setModal("payment");
                    setActionMenu(null);
                  }}
                  className="px-4 py-2 text-left hover:bg-stone-50 disabled:text-stone-300"
                >
                  Add payment
                </button>
                <button
                  disabled={!receiptPayment}
                  onClick={() => {
                    setModal("receipt");
                    setActionMenu(null);
                  }}
                  className="px-4 py-2 text-left hover:bg-stone-50 disabled:text-stone-300"
                >
                  View receipt
                </button>
              </>
            )}
            <button
              onClick={() => deleteBilling(selected)}
              className="px-4 py-2 text-left text-red-600 hover:bg-red-50"
            >
              Delete
            </button>
          </div>,
          document.body,
        )}
      {modal === "payment" && selected && !paymentReturnToDetails && (
        <BillingPaymentDialog
          selected={selected}
          onSaved={onBillingPaymentSaved}
          onClose={() => setModal("")}
          today={today}
        />
      )}
      {modal === "edit" && selected && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4">
          <form
            onSubmit={editBilling}
            className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl"
          >
            <div className="mb-5 flex justify-between">
              <div>
                <h3 className="text-lg font-semibold">Edit Billing</h3>
                <p className="mt-1 text-sm text-stone-500">
                  {selected.invoiceNumber} · {selected.tenantName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModal("")}
                aria-label="Close"
              >
                <X size={19} />
              </button>
            </div>
            {error && (
              <p className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">
                {error}
              </p>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-sm">
                Issued date
                <input
                  name="issuedDate"
                  type="date"
                  required
                  defaultValue={String(selected.issuedDate || today).slice(
                    0,
                    10,
                  )}
                  className="mt-1.5 w-full rounded-lg border px-3 py-2.5"
                />
              </label>
              <label className="text-sm">
                Due date
                <input
                  name="dueDate"
                  type="date"
                  required
                  defaultValue={String(selected.dueDate || today).slice(0, 10)}
                  className="mt-1.5 w-full rounded-lg border px-3 py-2.5"
                />
              </label>
            </div>
            <label className="mt-4 block text-sm">
              Notes
              <textarea
                name="notes"
                rows="4"
                defaultValue={selected.notes || ""}
                className="mt-1.5 w-full rounded-lg border p-3"
              />
            </label>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setModal("")}
                className="rounded-lg border px-4 py-2"
              >
                Cancel
              </button>
              <button
                disabled={busy}
                className="rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white"
              >
                {busy ? "Saving…" : "Save changes"}
              </button>
            </div>
          </form>
        </div>
      )}
      {modal === "view" && selected && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4">
          <div className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl">
            <div className="mb-5 flex justify-between">
              <h3 className="text-lg font-semibold">
                Billing {selected.invoiceNumber}
              </h3>
              <button onClick={() => setModal("")} aria-label="Close">
                <X size={19} />
              </button>
            </div>
            <dl className="space-y-3 text-sm">
              <div className="flex justify-between">
                <dt>Tenant</dt>
                <dd>{selected.tenantName}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Room</dt>
                <dd>{selected.roomName || selected.roomCode}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Coverage</dt>
                <dd>
                  {selected.periodStart
                    ? `${fmtDate(selected.periodStart)} – ${fmtDate(selected.periodEnd)}`
                    : "—"}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt>Issued date</dt>
                <dd>{fmtDate(selected.issuedDate)}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Due date</dt>
                <dd>{fmtDate(selected.dueDate)}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Monthly rent</dt>
                <dd>{money(selected.rentDue || 0)}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Other charges</dt>
                <dd>{money(selected.otherDue || 0)}</dd>
              </div>
              <div className="flex justify-between border-t pt-3 font-semibold">
                <dt>Total due</dt>
                <dd>{money(selected.total)}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Balance</dt>
                <dd>{money(selected.balance)}</dd>
              </div>
            </dl>
            {selected.notes && (
              <p className="mt-4 rounded-lg bg-stone-50 p-3 text-sm">
                {selected.notes}
              </p>
            )}
            <div className="mt-6 flex justify-end">
              <button
                onClick={() => setModal("")}
                className="rounded-lg border px-4 py-2"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      {modal === "receipt" && selected && receiptPayment && (
        <PaymentReceiptDocument
          payment={{
            ...receiptPayment,
            id: receiptPayment.id,
            invoiceId: selected.id,
            invoiceNumber: selected.invoiceNumber,
            amount: receiptPayment.amount,
          }}
          lease={{
            tenantName: selected.tenantName,
            roomName: selected.roomName,
            roomCode: selected.roomCode,
          }}
          billing={selected}
          onClose={() => setModal("view")}
          showAllBillingItems
        />
      )}
      {modal === "invoice" && selected && (
        <InvoiceDocument
          lease={{
            ...invoiceLease,
            tenantName: selected.tenantName,
            roomName: selected.roomName,
            roomCode: selected.roomCode,
          }}
          invoice={selected}
          onClose={() => setModal("view")}
        />
      )}
    </AdminFrame>
  );
}

function depositLocksPayment(payment) {
  return Boolean(payment.depositLocksPayment) || ["used", "refunded"].includes(payment.depositStatus);
}

const depositStatusActions = {
  unused: { label: "Unused", message: "This records the billed deposit as unused." },
  used: { label: "Used", message: "Confirm after the deposit has been used. This records the status of the billed deposit." },
  refunded: { label: "Refund", message: "Confirm after the refund has been handled. This records the status of the billed deposit." },
};

function depositStatusInBilling(payment) {
  return payment.depositBillingStatus ?? payment.depositStatus;
}

function depositAmountInBilling(payment) {
  if (payment.method === "security_deposit_credit") return payment.amount;
  return payment.depositBilled ?? payment.depositAmount;
}

function PaymentRecorder() {
  const role = localStorage.getItem("jolli_role");
  return <input readOnly value={role === "admin" ? "Admin" : "Staff"}
    className="mt-1.5 w-full rounded-lg border bg-stone-50 px-3 py-2.5 font-normal" />;
}

function PaymentCenterPage() {
  const { confirm } = useAdminInteractions();
  const location = useLocation();
  const [navigate, goBack] = useAdminNavigation();
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 10);
  const [{ tab, query, pageSize, page }, setList, changeListSection] = useAdminListHistory("payments", {
    tab: "completed",
    query: "",
    pageSize: 10,
    page: 0,
  });
  const setQuery = (value) => setList("query", value);
  const setPage = (value) => setList("page", value);
  const setPageSize = (value) => setList("pageSize", value);
  const [receipt, setReceipt] = useAdminOverlay("payment-receipt");
  const [pendingBilling, setPendingBilling] = useAdminOverlay("add-payment");
  const [recordOpen, setRecordOverlay] = useAdminOverlay("record-payment");
  const setRecordOpen = (open) => setRecordOverlay(open ? true : null);
  const [rows, setRows] = useState([]),
    [leases, setLeases] = useState([]),
    [outstandingBillings, setOutstandingBillings] = useState([]),
    [busy, setBusy] = useState(false),
    [menu, setMenu] = useState(null),
    [selected, setSelected] = useState(null),
    [paymentEdit, setPaymentEdit] = useState(null),
    [viewPayment, setViewPayment] = useState(null),
    [recordLeaseId, setRecordLeaseId] = useState(""),
    [recordInvoiceId, setRecordInvoiceId] = useState(""),
    [recordPaymentFor, setRecordPaymentFor] = useState("room_rent"),
    [recordMethod, setRecordMethod] = useState("cash");
  const paymentsListSection = `list:${tab}`;
  const paymentsSection = recordOpen ? "record"
    : pendingBilling ? "add"
    : receipt ? "receipt"
    : paymentsListSection;
  const [error, setError] = useAdminSectionMessage(paymentsSection);
  const [notice, setNotice, setNextNotice] = useAdminSectionMessage(paymentsSection);
  const recordReferenceRequired = paymentRequiresReference(recordMethod);
  const recordBillings = outstandingBillings.filter(
    (billing) => String(billing.leaseId) === recordLeaseId,
  );
  const recordBilling = recordBillings.find(
    (billing) => String(billing.id) === recordInvoiceId,
  );
  useEffect(() => {
    if (!menu) return;
    function closeOnOutsideClick(event) {
      if (event.target instanceof Element && !event.target.closest("[data-payment-actions]")) {
        setMenu(null);
      }
    }
    document.addEventListener("pointerdown", closeOnOutsideClick, true);
    return () => document.removeEventListener("pointerdown", closeOnOutsideClick, true);
  }, [menu]);
  useEffect(() => setMenu(null), [location.key]);
  async function load() {
    try {
      const [data, billings] = await Promise.all([
        api("/api/admin/payments"),
        api("/api/admin/payments/outstanding-billings"),
      ]);
      setRows(data);
      setOutstandingBillings(billings);
      return data;
    } catch (e) {
      setError(e.message);
      return null;
    }
  }
  async function openPaymentReceipt(payment) {
    setMenu(null);
    if (!payment.invoiceId) {
      setReceipt(payment);
      return;
    }
    try {
      const billingDetails = await api(
        `/api/admin/billings?invoiceId=${encodeURIComponent(payment.invoiceId)}`,
      );
      setReceipt({ ...payment, billingDetails });
    } catch (e) {
      setError(e.message);
      setReceipt(payment);
    }
  }
  useEffect(() => {
    load();
    api("/api/admin/leases")
      .then(setLeases)
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const paymentId = params.get("paymentId");
    const mode = params.get("view");
    if (!paymentId) {
      setViewPayment(null);
      setPaymentEdit(null);
      return;
    }
    let active = true;
    api(`/api/admin/payments/${encodeURIComponent(paymentId)}`)
      .then(async (payment) => {
        if (payment.invoiceId) {
          try {
            payment.billingDetails = await api(
              `/api/admin/billings?invoiceId=${encodeURIComponent(payment.invoiceId)}`,
            );
          } catch {
            payment.billingDetails = null;
          }
        }
        if (!active) return;
        setRows((previous) => previous.map((row) => row.id === payment.id ? payment : row));
        if (mode === "edit" && payment.status === "confirmed" && !Number(payment.editLocked) && payment.leaseId) {
          setViewPayment(payment);
          setPaymentEdit(payment);
        } else {
          setPaymentEdit(null);
          setViewPayment(payment);
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [location.search]);
  function openPaymentEdit(payment) {
    setMenu(null);
    setError("");
    setPaymentEdit(payment);
  }
  function closePaymentEdit() {
    setPaymentEdit(null);
    setError("");
    if (new URLSearchParams(location.search).get("view") === "edit") {
      navigate(`/admin/payments?paymentId=${encodeURIComponent(viewPayment?.id || paymentEdit?.id)}`);
    }
  }
  function editApprovedPayment(payment) {
    setMenu(null);
    if (payment.status !== "confirmed" || !payment.leaseId) return;
    if (Number(payment.editLocked)) {
      confirm({
        title: "Payment cannot be edited",
        message: "This payment is linked to a used or refunded security deposit. Its financial history is locked.",
        acknowledgeOnly: true,
        confirmLabel: "OK",
      });
      return;
    }
    openPaymentEdit(payment);
  }
  async function openPaymentDetails(payment) {
    setMenu(null);
    setError("");
    navigate(`/admin/payments?paymentId=${encodeURIComponent(payment.id)}`);
  }
  const pending = [
    ...outstandingBillings.map((billing) => ({
      ...billing,
      invoiceId: billing.id,
      outstandingBilling: true,
    })),
    ...rows.filter((row) => row.status === "pending"),
  ];
  const completed = rows.filter((row) => row.status !== "pending");
  const deposits = rows.filter(
    (row) => (row.method === "security_deposit_credit" && row.status === "confirmed")
      || (Number(row.depositAmount) > 0 && ["confirmed", "refunded"].includes(row.status)),
  );
  const source =
    tab === "pending" ? pending : tab === "deposits" ? deposits : completed;
  const filtered = source.filter((row) =>
    [
      row.tenantName,
      row.leaseNumber,
      row.invoiceNumber,
      row.paymentFor,
      row.method,
      row.reference,
      row.status,
      row.depositStatus,
      row.depositBillingStatus,
      row.outstandingBilling ? null : paymentNumber(row),
    ]
      .join(" ")
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize)),
    visible = filtered.slice(page * pageSize, (page + 1) * pageSize);
  useEffect(() => {
    if (rows.length && page >= pageCount) setPage(pageCount - 1);
  }, [rows.length, page, pageCount]);
  function openPaymentsTab(nextTab) {
    if (tab !== nextTab) changeListSection({ tab: nextTab, page: 0, query: "" });
    setMenu(null);
  }
  function openPendingBillingPayment(billing) {
    setError("");
    setMenu(null);
    setPendingBilling(billing);
  }
  async function onPendingPaymentSaved() {
    const updatedRows = await load();
    setNextNotice(paymentsListSection, updatedRows === null
      ? "Payment recorded, but the payments list could not be refreshed."
      : "Payment recorded.");
    setPendingBilling(null);
  }
  function openRecordPayment() {
    setError("");
    setMenu(null);
    setRecordLeaseId("");
    setRecordInvoiceId("");
    setRecordPaymentFor("room_rent");
    setRecordMethod("cash");
    setRecordOpen(true);
  }
  async function savePayment(event) {
    event.preventDefault();
    if (recordInvoiceId && !recordBilling) {
      setError("Select a billing with an outstanding balance.");
      return;
    }
    const form = new FormData(event.currentTarget);
    const descriptionRequired = form.get("paymentFor") === "other" || form.get("method") === "other";
    const description = descriptionRequired ? String(form.get("description") || "").trim() : null;
    if (descriptionRequired && !description) {
      setError("Enter a description for other payments.");
      return;
    }
    if (!(await confirm({
      title: `Record payment of ${precisePesoFormat.format(form.get("amount"))}?`,
      message: recordBilling?.invoiceNumber,
      confirmLabel: "Record payment",
    }))) return;
    setBusy(true);
    setError("");
    try {
      const month = String(form.get("coverageMonth") || "");
      await api(
        "/api/admin/leases/" + encodeURIComponent(recordLeaseId) + "/payments",
        {
          method: "POST",
          body: JSON.stringify({
            invoiceId: recordBilling?.id ?? null,
            amount: Number(form.get("amount")),
            paymentMethod: form.get("method"),
            paidDate: form.get("paidDate"),
            externalReference: String(form.get("reference") || "").trim() || null,
            paymentFor: form.get("paymentFor"),
            description,
            coverageMonth: month ? month + "-01" : null,
            notes: form.get("notes") || null,
          }),
        },
      );
      const updatedRows = await load();
      setNextNotice(paymentsListSection, updatedRows === null
        ? "Payment recorded, but the payments list could not be refreshed."
        : "Payment recorded.");
      setRecordOpen(false);
      setRecordLeaseId("");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function saveEdit(event) {
    event.preventDefault();
    if (!paymentEdit?.leaseId) return;
    const form = new FormData(event.currentTarget);
  const coveredMonth = String(paymentEdit.coverageMonth ||
    billingMonth(paymentEdit.invoiceNumber, paymentEdit.periodStart)).slice(0, 7);
    if (!(await confirm({ title: `Save changes to ${paymentNumber(paymentEdit)}?`, confirmLabel: "Save changes" }))) return;
    setBusy(true);
    setError("");
    try {
      await api(
        "/api/admin/leases/" +
          encodeURIComponent(paymentEdit.leaseId) +
          "/payments/" +
          encodeURIComponent(paymentEdit.id),
        {
          method: "PUT",
          body: JSON.stringify({
            invoiceId: paymentEdit.invoiceId || null,
            amount: Number(form.get("amount")),
            paymentMethod: form.get("method") || paymentEdit.method,
            paidDate: form.get("paidDate"),
            externalReference: String(form.get("reference") || "").trim() || null,
            paymentFor: paymentEdit.paymentFor || "room_rent",
            description: paymentEdit.description || null,
            coverageMonth: coveredMonth ? `${coveredMonth}-01` : null,
            notes: form.get("notes") || null,
          }),
        },
      );
      const updatedRows = await load();
      setPaymentEdit(null);
      if (viewPayment) {
        const refreshed = await api(`/api/admin/payments/${encodeURIComponent(paymentEdit.id)}`);
        setViewPayment(refreshed);
      }
      setNotice(updatedRows === null
        ? "Payment updated, but the payments list could not be refreshed."
        : "Payment updated.");
      if (new URLSearchParams(location.search).get("view") === "edit") {
        navigate(`/admin/payments?paymentId=${encodeURIComponent(paymentEdit.id)}`);
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function voidPayment(row) {
    setMenu(null);
    if (!row.leaseId || !["pending", "confirmed"].includes(row.status)) return;
    if (Number(row.editLocked)) {
      await confirm({
        title: "Payment cannot be voided",
        message: "This payment is linked to a used or refunded security deposit. Its financial history is locked.",
        acknowledgeOnly: true,
        confirmLabel: "OK",
      });
      return;
    }
    const path = paymentVoidPath(row.leaseId, row.id);
    if (!(await confirm({
      title: `Void payment ${paymentNumber(row)}?`,
      message: "The payment stays in your records. Its amount will be removed from the bill until restored.",
      confirmLabel: "Void payment",
      delayMs: 10_000,
      warning: true,
    }))) return;
    setError("");
    try {
      await api(path, { method: "POST" });
      setNotice("Payment voided.");
      await load();
    } catch (e) {
      setError(e.message);
    }
  }
  async function restorePayment(row) {
    setMenu(null);
    if (!row.leaseId || row.status !== "void") return;
    if (!(await confirm({
      title: `Restore payment ${paymentNumber(row)}?`,
      message: "The payment will count toward the billing again. Restoration is blocked if the billing has changed or the payment would exceed its remaining balance.",
      confirmLabel: "Restore payment",
      delayMs: 5_000,
      warning: true,
    }))) return;
    setError("");
    try {
      await api(paymentRestorePath(row.leaseId, row.id), { method: "POST" });
      setNotice("Payment restored.");
      await load();
    } catch (e) {
      setError(e.message);
    }
  }
  async function setDepositStatus(row, status) {
    setMenu(null);
    const currentStatus = depositStatusInBilling(row);
    if (currentStatus === status) return;
    setError("");
    const billedAmount = depositAmountInBilling(row);
    const amount = precisePesoFormat.format(billedAmount);
    if (!(await confirm({
      title: `Mark ${amount} as ${status}?`,
      message: depositStatusActions[status].message,
      confirmLabel: `Mark ${status}`,
      warning: true,
    }))) return;
    try {
      await api(`/api/admin/payments/${encodeURIComponent(row.id)}/security-deposit-status`, {
        method: "POST",
        body: JSON.stringify({ status, billedAmount, currentStatus }),
      });
      setNotice(`Security deposit marked ${status}.`);
      await load();
    } catch (e) {
      if (e.status === 409) await load();
      setError(e.message);
    }
  }
  const tableTools = (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b p-3">
      <label className="flex items-center gap-2 text-sm text-stone-500">
        Show
        <select
          value={pageSize}
          onChange={(e) => {
            setPageSize(Number(e.target.value));
            setPage(0);
          }}
          className="rounded-lg border px-2 py-1.5 text-sm text-stone-700"
        >
          <option value={10}>10</option>
          <option value={25}>25</option>
          <option value={50}>50</option>
        </select>
      </label>
      <input
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setPage(0);
        }}
        placeholder={
          tab === "deposits"
            ? "Search security deposits..."
            : "Search payments..."
        }
        className="w-full rounded-lg border px-3 py-2 text-sm sm:w-64"
      />
    </div>
  );
  return (
    <AdminFrame
      title={recordOpen ? "Record Payment" : viewPayment ? "Payment Details" : "Payments"}
    >
      {recordOpen ? (
        <div className="mx-auto max-w-7xl p-5 sm:p-8">
          <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-stone-500">Payment management</p>
              <h2 className="mt-1 text-2xl font-semibold">Record Payment</h2>
            </div>
            <button type="button" onClick={() => setRecordOpen(false)} disabled={busy}
              className="rounded-lg border border-stone-300 bg-white px-4 py-2.5 text-sm text-stone-600">
              Back to payments
            </button>
          </div>
          <form
            onSubmit={savePayment}
            className="overflow-hidden rounded-xl border border-stone-200 bg-white"
          >
            <div className="border-b p-6">
              <h3 className="text-xl font-semibold">Payment Allocation</h3>
              <p className="mt-1 text-sm text-stone-500">Select a lease and optionally apply the payment to an outstanding billing.</p>
            </div>
            {error && (
              <p className="mx-6 mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">
                {error}
              </p>
            )}
            <div className="grid gap-5 border-b p-6 sm:grid-cols-2">
              <label className="text-sm font-medium sm:col-span-2">
                Lease *
                <select
                  required
                  value={recordLeaseId}
                  onChange={(e) => {
                    setRecordLeaseId(e.target.value);
                    setRecordInvoiceId("");
                  }}
                  className="mt-1.5 w-full rounded-lg border bg-white px-3 py-3"
                >
                  <option value="">Select a lease</option>
                  {leases.map((lease) => (
                    <option key={lease.id} value={lease.id}>
                      {lease.tenantName} — {lease.roomName || lease.roomCode} —{" "}
                      {lease.leaseNumber}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm font-medium sm:col-span-2">
                Apply to Billing
                <select
                  name="invoiceId"
                  value={recordInvoiceId}
                  onChange={(e) => setRecordInvoiceId(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border bg-white px-3 py-3"
                >
                  <option value="">Not linked to a billing</option>
                  {recordBillings.map((billing) => (
                    <option key={billing.id} value={billing.id}>
                      {billing.invoiceNumber} — {precisePesoFormat.format(billing.balance)} remaining
                    </option>
                  ))}
                </select>
                <span className="mt-1 block text-xs font-normal text-stone-500">
                  Link rent and utility payments to an open billing whenever possible.
                </span>
              </label>
              {recordBilling && (
                <div className="flex items-center justify-between rounded-lg border border-blue-100 bg-blue-50 px-4 py-3 text-sm text-blue-600 sm:col-span-2">
                  <span>Selected billing balance</span>
                  <strong>{precisePesoFormat.format(recordBilling.balance)}</strong>
                </div>
              )}
              <label className="text-sm font-medium">
                Payment For *
                <select
                  name="paymentFor"
                  value={recordPaymentFor}
                  onChange={(e) => setRecordPaymentFor(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border bg-white px-3 py-3"
                >
                  <option value="billing">Billing</option>
                  <option value="room_rent">Room Rent</option>
                  <option value="wifi">WiFi</option>
                  <option value="water">Water</option>
                  <option value="electric">Electricity</option>
                  <option value="security_deposit">Security Deposit</option>
                  <option value="other">Other</option>
                </select>
              </label>
              <label className="text-sm font-medium">
                Amount *
                <span className="mt-1.5 flex overflow-hidden rounded-lg border">
                  <span className="grid w-11 place-items-center border-r text-stone-500">
                    ₱
                  </span>
                  <input
                    name="amount"
                    type="number"
                    min="0.01"
                    max={recordBilling?.balance}
                    step="0.01"
                    required
                    className="min-w-0 flex-1 px-3 py-3"
                  />
                </span>
              </label>
              <label className="text-sm font-medium">
                Payment Method *
                <select
                  name="method"
                  value={recordMethod}
                  onChange={(e) => setRecordMethod(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border bg-white px-3 py-3"
                >
                  <option value="cash">Cash</option>
                  <option value="bank_transfer">Bank Transfer</option>
                  <option value="gcash">GCash</option>
                  <option value="maya">Maya</option>
                  <option value="cheque">Cheque</option>
                  <option value="direct_to_owner">Direct to Owner</option>
                  <option value="other">Other</option>
                </select>
              </label>
              <label className="text-sm font-medium">
                Covered Month
                <input
                  name="coverageMonth"
                  type="month"
                  defaultValue={today.slice(0, 7)}
                  className="mt-1.5 w-full rounded-lg border px-3 py-3"
                />
              </label>
              <label className="text-sm font-medium">
                Payment Date *
                <input
                  name="paidDate"
                  type="date"
                  required
                  defaultValue={today}
                  className="mt-1.5 w-full rounded-lg border px-3 py-3"
                />
              </label>
              <label className="text-sm font-medium">
                Recorded by
                <PaymentRecorder />
              </label>
              <label className="text-sm font-medium">
                Reference Number{recordReferenceRequired && " *"}
                <input
                  name="reference"
                  required={recordReferenceRequired}
                  maxLength={200}
                  className="mt-1.5 w-full rounded-lg border px-3 py-3"
                />
              </label>
              {(recordMethod === "other" || recordPaymentFor === "other") && (
                <label className="text-sm font-medium">
                  Description *
                  <input
                    name="description"
                    required
                    maxLength={255}
                    className="mt-1.5 w-full rounded-lg border px-3 py-3"
                  />
                </label>
              )}
              <label className="text-sm font-medium sm:col-span-2">
                Notes
                <textarea
                  name="notes"
                  rows="3"
                  className="mt-1.5 w-full rounded-lg border p-3"
                />
              </label>
            </div>
            <div className="flex justify-end gap-3 p-6">
              <button
                type="button"
                onClick={() => setRecordOpen(false)}
                disabled={busy}
                className="rounded-lg border px-4 py-2.5"
              >
                Cancel
              </button>
              <button
                disabled={busy || !recordLeaseId}
                className="rounded-lg bg-blue-700 px-5 py-2.5 font-semibold text-white"
              >
                {busy ? "Saving…" : "Record Payment"}
              </button>
            </div>
          </form>
        </div>
      ) : viewPayment ? (
        <PaymentDetailsPage
          payment={viewPayment}
          onEdit={() => editApprovedPayment(viewPayment)}
          onBack={() => goBack("/admin/payments")}
          onBilling={() =>
            navigate(
              "/admin/billings?invoiceId=" +
                encodeURIComponent(viewPayment.invoiceId) +
                "&from=payments",
            )
          }
          onReceipt={() => {
            setReceipt(viewPayment);
          }}
        />
      ) : (
        <div className="mx-auto max-w-7xl p-5 sm:p-8">
          <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 className="text-2xl font-semibold">Payments</h2>
            </div>
            <button
              onClick={() => openRecordPayment()}
              className="rounded-lg bg-blue-700 px-4 py-3 text-sm font-semibold text-white"
            >
              Record Payment
            </button>
          </div>
          {notice && (
            <p className="mb-4 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">
              {notice}
            </p>
          )}
          {error && !recordOpen && !pendingBilling && !receipt && !paymentEdit && (
            <p className="mb-4 rounded-xl bg-red-50 p-4 text-sm text-red-700">
              {error}
            </p>
          )}
          <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
            <div className="inline-flex overflow-hidden rounded-lg border border-stone-400 text-sm">
              <button
                onClick={() => openPaymentsTab("pending")}
                className={
                  "px-4 py-3 " +
                  (tab === "pending"
                    ? "bg-blue-700 font-semibold text-white"
                    : "bg-white text-stone-600")
                }
              >
                Pending{" "}
                <span
                  className={
                    tab === "pending" ? "text-white/70" : "text-stone-400"
                  }
                >
                  ({pending.length})
                </span>
              </button>
              <button
                onClick={() => openPaymentsTab("completed")}
                className={
                  "border-l border-stone-400 px-4 py-3 " +
                  (tab === "completed"
                    ? "bg-blue-700 font-semibold text-white"
                    : "bg-white text-stone-600")
                }
              >
                Completed{" "}
                <span
                  className={
                    tab === "completed" ? "text-white/70" : "text-stone-400"
                  }
                >
                  ({completed.length})
                </span>
              </button>
              <button
                onClick={() => openPaymentsTab("deposits")}
                className={
                  "border-l border-stone-400 px-4 py-3 " +
                  (tab === "deposits"
                    ? "bg-blue-700 font-semibold text-white"
                    : "bg-white text-stone-600")
                }
              >
                Security Deposits{" "}
                <span
                  className={
                    tab === "deposits" ? "text-white/70" : "text-stone-400"
                  }
                >
                  ({deposits.length})
                </span>
              </button>
            </div>
          </div>
          <section className="overflow-hidden rounded-xl border border-stone-200 bg-white">
            <div className="border-b p-5">
              <h3 className="font-semibold">
                {tab === "pending"
                  ? "Pending Payments"
                  : tab === "deposits"
                    ? "Security Deposit Payments"
                    : "Completed Payments"}
              </h3>
              <p className="mt-1 text-sm text-stone-500">
                {tab === "pending"
                  ? "Billings with a balance and payments awaiting confirmation."
                  : tab === "deposits"
                    ? "Deposit payments and security deposit credits applied to billings."
                    : "Approved, rejected, and voided payment records."}
              </p>
            </div>
            {tableTools}
            <div className="overflow-x-auto">
              <table className={tab === "deposits"
                ? "w-full min-w-[1200px] table-fixed text-left text-sm lg:min-w-0 [&_td]:break-words"
                : "w-full min-w-[1200px] text-left text-sm"}>
                <thead className="border-b bg-stone-50 text-xs uppercase text-stone-500">
                  <tr>
                    {(tab === "deposits"
                      ? [
                          "Payment ID",
                          "Tenant",
                          "Lease",
                          "Billing",
                          "Deposit amount",
                          "Status",
                          "Actions",
                        ]
                      : [
                          "Tenant",
                          "Lease",
                          "Billing",
                          "Source",
                          "Amount",
                          "Month",
                          tab === "pending" ? "Due / Paid date" : "Date",
                          ...(tab === "pending" ? [] : ["Method"]),
                          "Status",
                          "Actions",
                        ]
                    ).map((label) => (
                      <th key={label} className={`px-4 py-4 ${tab === "deposits" && label === "Payment ID" ? "w-[205px] whitespace-nowrap" : ""}`}>
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {visible.map((row) => (
                    <tr
                      key={`${row.outstandingBilling ? "billing" : "payment"}-${row.id}`}
                      className="hover:bg-stone-50"
                    >
                      {tab === "deposits" ? (
                        <>
                          <td className="w-[205px] whitespace-nowrap px-4 py-4 font-medium">
                            <button
                              type="button"
                              onClick={() => openPaymentDetails(row)}
                              className="whitespace-nowrap text-blue-700 hover:underline"
                            >
                              {paymentNumber(row)}
                            </button>
                          </td>
                          <td className="px-4 py-4">
                            <button
                              disabled={
                                !row.tenantId || row.tenantDeleted
                              }
                              onClick={() =>
                                navigate(
                                  `/admin/tenants?tenant=${encodeURIComponent(row.tenantId)}&from=payments`,
                                )
                              }
                              title={row.tenantDeleted ? "Deleted tenant; record retained" : undefined}
                              className={`text-left hover:underline disabled:cursor-not-allowed disabled:no-underline ${row.tenantDeleted ? "text-stone-400" : "text-blue-700"}`}
                            >
                              {row.tenantName || "—"}
                            </button>
                          </td>
                          <td className="px-4 py-4">
                            <button
                              disabled={!row.leaseId}
                              onClick={() =>
                                navigate(
                                  `/admin/leases?lease=${encodeURIComponent(row.leaseId)}&view=detail&from=payments`,
                                )
                              }
                              className="text-left text-blue-700 hover:underline disabled:cursor-not-allowed disabled:text-stone-400"
                            >
                              {row.leaseNumber || "—"}
                            </button>
                          </td>
                          <td className="px-4 py-4">
                            {row.invoiceId ? (
                              <button
                                onClick={() =>
                                  navigate(
                                    `/admin/billings?invoiceId=${encodeURIComponent(row.invoiceId)}&from=payments`,
                                  )
                                }
                                className="text-left text-blue-700 hover:underline"
                              >
                                {row.invoiceNumber || paymentNumber(row)}
                              </button>
                            ) : (
                              row.invoiceNumber || paymentNumber(row)
                            )}
                          </td>
                          <td className="px-4 py-4 font-semibold">
                            {precisePesoFormat.format(depositAmountInBilling(row))}
                          </td>
                          <td className="px-4 py-4">
                            <span
                              className={`rounded-full px-2.5 py-1 text-xs capitalize ${depositStatusInBilling(row) === "unused" ? "bg-stone-100 text-stone-600" : "bg-emerald-50 text-emerald-700"}`}
                              title={row.depositBillingStatus === "unused" && row.depositStatus === "used"
                                ? "The deposit was revised. Actions use the current billed amount."
                                : undefined}
                            >
                              {depositStatusInBilling(row)}
                            </span>
                          </td>
                        </>
                      ) : (
                        <>
                          <td className="px-4 py-4 font-medium">
                            <button
                              disabled={
                                !row.tenantId || row.tenantDeleted
                              }
                              onClick={() =>
                                navigate(
                                  `/admin/tenants?tenant=${encodeURIComponent(row.tenantId)}&from=payments`,
                                )
                              }
                              title={row.tenantDeleted ? "Deleted tenant; record retained" : undefined}
                              className={`text-left hover:underline disabled:cursor-not-allowed disabled:no-underline ${row.tenantDeleted ? "text-stone-400" : "text-blue-700"}`}
                            >
                              {row.tenantName || "—"}
                            </button>
                          </td>
                          <td className="px-4 py-4">
                            <button
                              disabled={!row.leaseId}
                              onClick={() =>
                                navigate(
                                  `/admin/leases?lease=${encodeURIComponent(row.leaseId)}&view=detail&from=payments`,
                                )
                              }
                              className="text-left text-blue-700 hover:underline disabled:cursor-not-allowed disabled:text-stone-400"
                            >
                              {row.leaseNumber || "—"}
                            </button>
                          </td>
                          <td className="px-4 py-4">
                            {row.invoiceId ? (
                              <button
                                onClick={() =>
                                  navigate(
                                    `/admin/billings?invoiceId=${encodeURIComponent(row.invoiceId)}&from=payments`,
                                  )
                                }
                                className="text-left text-blue-700 hover:underline"
                              >
                                {row.invoiceNumber || paymentNumber(row)}
                              </button>
                            ) : (
                              <button
                                onClick={() => openPaymentDetails(row)}
                                className="text-left text-blue-700 hover:underline"
                              >
                                {paymentNumber(row)}
                              </button>
                            )}
                          </td>
                          <td className="px-4 py-4">
                            <span className="whitespace-nowrap rounded bg-stone-100 px-2 py-1 text-xs">
                              {row.outstandingBilling ? "Billing" : row.source}
                            </span>
                          </td>
                          <td className="px-4 py-4 font-semibold">
                            {row.outstandingBilling ? (
                              <>
                                {precisePesoFormat.format(row.balance)}
                                <span className="block text-xs font-normal text-stone-500">
                                  Balance due
                                </span>
                              </>
                            ) : money(row.amount)}
                          </td>
                          <td className="px-4 py-4">
                            {row.coverageMonth ||
                              billingMonth(row.invoiceNumber, row.periodStart) ||
                              "—"}
                          </td>
                          <td className="px-4 py-4">
                            {row.outstandingBilling
                              ? fmtDate(row.dueDate)
                              : row.paidAt ? fmtDate(row.paidAt) : "—"}
                          </td>
                          {tab !== "pending" && (
                            <td className="px-4 py-4">{row.method || "—"}</td>
                          )}
                          <td className="px-4 py-4">
                            <span
                              className={
                                "rounded-full px-2.5 py-1 text-xs " +
                                (row.status === "confirmed"
                                  ? "bg-emerald-50 text-emerald-700"
                                  : row.status === "rejected" ||
                                      (tab === "pending" && row.status?.toLowerCase() === "overdue")
                                    ? "bg-red-50 text-red-700"
                                    : "bg-stone-100 text-stone-600")
                              }
                            >
                              {row.status === "confirmed"
                                ? "Approved"
                                : row.status === "superseded"
                                  ? "Superseded"
                                  : row.status === "void" ? "Voided" : row.status}
                            </span>
                          </td>
                        </>
                      )}
                      <td className="relative whitespace-nowrap px-4 py-4">
                        {row.outstandingBilling ? (
                          <button
                            type="button"
                            data-payment-add
                            onClick={() => openPendingBillingPayment(row)}
                            className="whitespace-nowrap rounded-lg bg-blue-700 px-3 py-2 text-sm font-medium text-white hover:bg-blue-800"
                          >
                            Add Payment
                          </button>
                        ) : (
                          <div className="flex items-center gap-2">
                          <button
                            type="button"
                            data-payment-actions
                            aria-expanded={menu?.id === row.id}
                            onClick={(event) => {
                              if (menu?.id === row.id) {
                                setMenu(null);
                                return;
                              }
                              const rect =
                                event.currentTarget.getBoundingClientRect();
                              setSelected(row);
                              setMenu({
                                id: row.id,
                                top: Math.min(
                                  rect.bottom + 5,
                                  window.innerHeight - 175,
                                ),
                                left: Math.max(8, rect.right - 170),
                              });
                            }}
                            className="inline-flex min-w-[108px] items-center justify-center gap-1 whitespace-nowrap rounded-lg border px-3 py-2 text-sm"
                          >
                            Actions <ChevronDown size={14} />
                          </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                  {!visible.length && (
                    <tr>
                      <td
                        colSpan={tab === "deposits" ? 7 : tab === "pending" ? 9 : 10}
                        className="p-10 text-center text-stone-500"
                      >
                        {query
                          ? "No matching records."
                          : tab === "pending"
                            ? "No pending payments or outstanding billings."
                            : "No payments to show."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-sm text-stone-500">
              <span>
                Showing {filtered.length ? page * pageSize + 1 : 0} to{" "}
                {Math.min((page + 1) * pageSize, filtered.length)} of{" "}
                {filtered.length} entries
              </span>
              <div className="flex items-center gap-2">
                <button
                  disabled={!page}
                  onClick={() => changeListSection({ page: page - 1 })}
                  className="rounded border px-3 py-2 disabled:opacity-40"
                >
                  Previous
                </button>
                <span>
                  {page + 1} / {pageCount}
                </span>
                <button
                  disabled={page + 1 >= pageCount}
                  onClick={() => changeListSection({ page: page + 1 })}
                  className="rounded border px-3 py-2 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </section>
        </div>
      )}
      {menu &&
        selected &&
        createPortal(
          <div
            data-payment-actions
            style={{
              position: "fixed",
              top: menu.top,
              left: menu.left,
              zIndex: 1000,
            }}
            className="grid min-w-40 rounded-xl border border-stone-200 bg-white py-0.5 text-sm shadow-xl"
          >
            {tab === "deposits" ? (
              Object.entries(depositStatusActions)
                .filter(([status]) => status !== depositStatusInBilling(selected))
                .map(([status, action]) => (
                  <button key={status} type="button" onClick={() => setDepositStatus(selected, status)} className="px-4 py-2 text-left hover:bg-stone-50">
                    {action.label}
                  </button>
                ))
            ) : (
              <>
            <button
              onClick={() => openPaymentDetails(selected)}
              className="px-4 py-2 text-left hover:bg-stone-50"
            >
              View
            </button>
            {selected.status === "confirmed" && selected.leaseId && (
              <button type="button" onClick={() => editApprovedPayment(selected)}
                className="px-4 py-2 text-left hover:bg-stone-50">
                Edit
              </button>
            )}
            <button
              onClick={() => openPaymentReceipt(selected)}
              className="px-4 py-2 text-left hover:bg-stone-50"
            >
              View receipt
            </button>
            {selected.leaseId && ["pending", "confirmed"].includes(selected.status) && (
              <button
                type="button"
                onClick={() => voidPayment(selected)}
                className="px-4 py-2 text-left text-red-600 hover:bg-red-50"
              >
                Void
              </button>
            )}
            {selected.leaseId && selected.status === "void" && (
              <button
                type="button"
                onClick={() => restorePayment(selected)}
                className="px-4 py-2 text-left text-blue-700 hover:bg-blue-50"
              >
                Restore
              </button>
            )}
              </>
            )}
          </div>,
          document.body,
        )}

      {paymentEdit && (
        <PaymentEditDialog
          key={paymentEdit.id}
          payment={paymentEdit}
          onClose={closePaymentEdit}
          onSubmit={saveEdit}
          error={error}
          busy={busy}
        />
      )}
      {receipt && (
        <PaymentReceiptDocument
          payment={receipt}
          lease={{
            tenantName: receipt.tenantName || "Tenant",
            roomName: receipt.roomName,
          }}
          billing={receipt.billingDetails || {
            balance: receipt.billingBalance,
            periodStart: receipt.periodStart,
            periodEnd: receipt.periodEnd,
            type: "rent",
          }}
          onClose={() => setReceipt(null)}
        />
      )}
      {pendingBilling && (
        <BillingPaymentDialog
          selected={pendingBilling}
          onSaved={onPendingPaymentSaved}
          onClose={() => setPendingBilling(null)}
          today={today}
        />
      )}
    </AdminFrame>
  );
}

function LedgerPage() {
  const [{ tab, transactionQuery, blockQuery }, setList, changeListSection] = useAdminListHistory("ledger", {
    tab: "transactions", transactionQuery: "", blockQuery: "",
  });
  const [tx, setTx] = useState([]);
  const [blocks, setBlocks] = useState([]);
  const [hashResult, setHashResult] = useState(null);
  const [error, setError] = useState("");
  const [selectedTransaction, setSelectedTransaction] = useAdminOverlay("ledger-transaction");
  const [receiptPayment, setReceiptPayment] = useAdminOverlay("ledger-receipt");
  const search = transactionQuery.trim().toLowerCase();
  const transactionHash = /^[a-f0-9]{64}$/.test(search) ? search : "";
  const currentHashResult = hashResult?.hash === transactionHash ? hashResult : null;
  useEffect(() => {
    Promise.all([
      api("/api/admin/ledger/transactions"),
      api("/api/admin/ledger/blocks"),
    ])
      .then(([t, b]) => {
        setTx(t);
        setBlocks(b);
      })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    if (tab !== "transactions" || !transactionHash) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ transactionHash });
    api(`/api/admin/ledger/transactions?${params}`, {
      signal: controller.signal,
    })
      .then((rows) => {
        if (!controller.signal.aborted) {
          setHashResult({ hash: transactionHash, rows });
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setHashResult({ hash: transactionHash, error: e.message });
        }
      });
    return () => controller.abort();
  }, [tab, transactionHash]);
  return (
    <AdminFrame title="Blockchain ledger">
      <div className="mx-auto max-w-7xl p-5 sm:p-8">
        <div className="mb-5">
          <h2 className="text-2xl font-semibold">Blockchain ledger</h2>
          <p className="mt-1 text-sm text-stone-500">
            Blocks and transaction records currently stored in your ledger
            tables.
          </p>
        </div>
        {error && (
          <p className="mb-4 rounded-xl bg-red-50 p-4 text-sm text-red-700">
            {error}
          </p>
        )}
        <div className="mb-5 grid gap-4 sm:grid-cols-3">
          <Stat
            label="Ledger blocks"
            value={blocks.length}
            caption="Most recent 100 blocks"
            Icon={Blocks}
          />
          <Stat
            label="Transactions"
            value={tx.length}
            caption="Most recent 100 records"
            Icon={CircleDollarSign}
            tone="blue"
          />
          <Stat
            label="Integrity model"
            value="Hash linked"
            caption="Previous block and payload hashes"
            Icon={ShieldCheck}
            tone="purple"
          />
        </div>
        <div aria-label="Ledger sections" role="group" className="mb-5 inline-flex overflow-hidden rounded-lg border border-stone-400 text-sm">
          {[
            ["transactions", "Transactions"],
            ["blocks", "Blocks"],
          ].map(([id, label], index) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              onClick={() => changeListSection({ tab: id })}
              className={`px-4 py-3 ${index ? "border-l border-stone-400" : ""} ${tab === id ? "bg-blue-700 font-semibold text-white" : "bg-white text-stone-600"}`}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === "transactions" ? (
          <Panel key="transactions" title="Transactions">
          <div className="p-4">
            <DataTable
              searchHint="Search transaction hash…"
              query={transactionQuery}
              onQueryChange={(value) => setList("transactionQuery", value)}
              historySection="ledger-transactions"
              searchMessage={transactionHash && (currentHashResult
                ? currentHashResult.error
                : "Searching ledger…")}
              rows={transactionHash ? currentHashResult?.rows ?? [] : tx}
              empty="No ledger transactions recorded yet."
              columns={[
                {
                  key: "transactionHash",
                  label: "Transaction hash",
                  width: "18%",
                  nowrap: true,
                  render: (r) => (
                    <span
                      title={r.transactionHash}
                      className="font-mono text-xs"
                    >
                      {shortHash(r.transactionHash)}
                    </span>
                  ),
                },
                { key: "blockHeight", label: "Block", width: "7%" },
                {
                  key: "type",
                  label: "Type",
                  width: "14%",
                  render: (r) => String(r.type).replaceAll("_", " "),
                },
                {
                  key: "amount",
                  label: "Amount",
                  width: "12%",
                  render: (r) => r.amount == null ? "—" : precisePesoFormat.format(r.amount),
                },
                { key: "recordedBy", label: "Recorded by", width: "13%" },
                {
                  key: "recordedAt",
                  label: "Recorded at",
                  width: "18%",
                  nowrap: true,
                  render: (r) => fmtDateTime(r.recordedAt, true),
                },
                { key: "paymentStatus", label: "Payment status", width: "11%" },
                {
                  key: "details",
                  label: "Info",
                  width: "7%",
                  render: (row) => (
                    <button
                      type="button"
                      onClick={() => setSelectedTransaction(row)}
                      aria-label={`View transaction ${row.id} details`}
                      title="View transaction details"
                      className="grid size-9 place-items-center rounded-lg border border-stone-300 text-stone-600 hover:border-blue-500 hover:text-blue-700"
                    >
                      <Eye size={17} />
                    </button>
                  ),
                },
              ]}
            />
          </div>
          </Panel>
        ) : (
          <Panel key="blocks" title="Blocks">
            <div className="p-4">
              <DataTable
                searchHint="Search blocks…"
                query={blockQuery}
                onQueryChange={(value) => setList("blockQuery", value)}
                historySection="ledger-blocks"
                rows={blocks}
                empty="No blocks recorded yet."
                columns={[
                  { key: "blockHeight", label: "Height" },
                  {
                    key: "blockHash",
                    label: "Block hash",
                    render: (r) => (
                      <span title={r.blockHash} className="font-mono text-xs">
                        {shortHash(r.blockHash)}
                      </span>
                    ),
                  },
                  {
                    key: "previousBlockHash",
                    label: "Previous hash",
                    render: (r) => (
                      <span
                        title={r.previousBlockHash}
                        className="font-mono text-xs"
                      >
                        {r.previousBlockHash ? shortHash(r.previousBlockHash) : "—"}
                      </span>
                    ),
                  },
                  { key: "transactionCount", label: "Transactions" },
                  {
                    key: "createdAt",
                    label: "Created",
                    render: (row) => fmtDateTime(row.createdAt),
                  },
                ]}
              />
            </div>
          </Panel>
        )}
        {selectedTransaction &&
          createPortal(
            <div
              className="fixed inset-0 z-[100] grid place-items-center bg-black/40 p-4"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) {
                  setSelectedTransaction(null);
                }
              }}
            >
              <section
                role="dialog"
                aria-modal="true"
                aria-labelledby="ledger-transaction-title"
                className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-stone-200 bg-white shadow-2xl"
              >
                <header className="flex items-start justify-between gap-4 border-b bg-stone-50/80 p-6">
                  <div className="flex items-start gap-3">
                    <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-blue-50 text-blue-700">
                      <Fingerprint size={21} />
                    </span>
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                        Blockchain ledger
                      </p>
                      <h3
                        id="ledger-transaction-title"
                        className="mt-1 text-xl font-semibold text-stone-900"
                      >
                        Transaction details
                      </h3>
                      <p className="mt-1 text-sm text-stone-500">
                        Record #{selectedTransaction.id}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedTransaction(null)}
                    aria-label="Close transaction details"
                    className="grid size-9 place-items-center rounded-lg text-stone-500 hover:bg-stone-100"
                  >
                    <X size={19} />
                  </button>
                </header>
                <div className="space-y-6 p-6">
                  <div className="grid gap-3 sm:grid-cols-3">
                    {[
                      [selectedTransaction.type === "adjustment" ? "Adjusted amount" : "Amount",
                        selectedTransaction.amount == null ? "Unavailable" : precisePesoFormat.format(selectedTransaction.amount)],
                      ["Block", selectedTransaction.blockHeight ?? "—"],
                      ["Transaction type", String(selectedTransaction.type || "—").replaceAll("_", " ")],
                    ].map(([label, value]) => (
                      <div key={label} className="rounded-xl border border-stone-200 bg-white p-4">
                        <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">
                          {label}
                        </p>
                        <p className="mt-2 text-base font-semibold capitalize text-stone-900">
                          {value}
                        </p>
                      </div>
                    ))}
                  </div>
                  <section>
                    <h4 className="mb-3 text-sm font-semibold text-stone-800">
                      Payment record
                    </h4>
                    <div className="grid overflow-hidden rounded-xl border border-stone-200 sm:grid-cols-2">
                      {[
                        ["Payment ID", selectedTransaction.paymentId || "—"],
                        ...(selectedTransaction.type === "adjustment" ? [[
                          "Previous amount",
                          selectedTransaction.previousAmount == null
                            ? "Unavailable"
                            : precisePesoFormat.format(selectedTransaction.previousAmount),
                        ]] : []),
                        ["Payment status", selectedTransaction.paymentStatus || "—"],
                        ["Payment for", paymentForLabel(selectedTransaction.paymentFor, selectedTransaction.description)],
                        ["Payment method", selectedTransaction.paymentMethod || "—"],
                        ["Recorded by", selectedTransaction.recordedBy || "—"],
                        ["Recorded at", fmtDateTime(selectedTransaction.recordedAt, true)],
                      ].map(([label, value], index) => (
                        <div
                          key={label}
                          className={`border-b border-stone-200 p-4 last:border-0 sm:last:border-b-0 ${index % 2 === 1 ? "sm:border-l" : ""}`}
                        >
                          <p className="text-xs font-medium uppercase tracking-wide text-stone-500">
                            {label}
                          </p>
                          <p className="mt-1 text-sm font-medium capitalize text-stone-800">
                            {value}
                          </p>
                        </div>
                      ))}
                    </div>
                  </section>
                  {selectedTransaction.paymentId && selectedTransaction.amount != null && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => setReceiptPayment(selectedTransaction)}
                        className="rounded-lg border border-blue-600 px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50"
                      >
                        View receipt
                      </button>
                    </div>
                  )}
                  {paymentBillItems(selectedTransaction).length > 0 && (
                    <section>
                      <h4 className="mb-3 text-sm font-semibold text-stone-800">
                        Exact billed items paid
                      </h4>
                      <div className="overflow-hidden rounded-xl border border-stone-200">
                        {paymentBillItems(selectedTransaction).map((item, index) => (
                          <div
                            key={`${item.chargeId || item.type}-${index}`}
                            className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 px-4 py-3 last:border-0"
                          >
                            <div>
                              <p className="text-sm font-medium text-stone-800">
                                {billingItemLabel(item)}
                              </p>
                              {item.appliedAmount != null && (
                                <p className="mt-0.5 text-xs text-stone-500">
                                  Amount applied
                                </p>
                              )}
                            </div>
                            <p className="text-sm font-semibold text-stone-900">
                              {money(item.appliedAmount ?? item.amount)}
                            </p>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                  <section>
                    <h4 className="mb-3 text-sm font-semibold text-stone-800">
                      Chain hashes
                    </h4>
                    <div className="space-y-3">
                      {[
                        ["Previous block", selectedTransaction.previousBlockHash || ""],
                        ["Payload", selectedTransaction.payloadHash],
                        ["Block", selectedTransaction.blockHash],
                        ["Transaction", selectedTransaction.transactionHash],
                      ].map(([label, value]) => (
                        <div key={label} className="rounded-xl border border-stone-200 bg-stone-50 p-4">
                          <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">
                            {label} hash
                          </p>
                          <code className="mt-2 block break-all text-xs leading-5 text-stone-700">
                            {value || "—"}
                          </code>
                        </div>
                      ))}
                    </div>
                  </section>
                </div>
                <footer className="flex justify-end border-t bg-stone-50/80 p-4">
                  <button
                    type="button"
                    onClick={() => setSelectedTransaction(null)}
                    className="rounded-lg border border-stone-300 bg-white px-4 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50"
                  >
                    Close
                  </button>
                </footer>
              </section>
            </div>,
            document.body,
          )}
        {receiptPayment && (
          <PaymentReceiptDocument
            payment={{
              id: receiptPayment.paymentId,
              invoiceId: receiptPayment.invoiceId,
              invoiceNumber: receiptPayment.invoiceNumber,
              amount: receiptPayment.amount,
              method: receiptPayment.paymentMethod,
              paymentFor: receiptPayment.paymentFor,
              description: receiptPayment.description,
              reference: receiptPayment.reference,
              notes: receiptPayment.notes,
              status: receiptPayment.paymentStatus,
              paidAt: receiptPayment.paidAt || receiptPayment.recordedAt,
              coverageMonth: receiptPayment.coverageMonth,
              periodStart: receiptPayment.periodStart,
              periodEnd: receiptPayment.periodEnd,
              billItemsSnapshot: receiptPayment.billItemsSnapshot,
              contactPhone: receiptPayment.contactPhone,
              contactEmail: receiptPayment.contactEmail,
            }}
            lease={{
              tenantName: receiptPayment.tenantName,
              roomName: receiptPayment.roomName,
            }}
            billing={
              receiptPayment.invoiceId
                ? {
                    total: receiptPayment.billingTotal,
                    amountPaid: receiptPayment.billingAmountPaid,
                    balance: receiptPayment.billingBalance,
                    periodStart: receiptPayment.periodStart,
                    periodEnd: receiptPayment.periodEnd,
                  }
                : null
            }
            onClose={() => setReceiptPayment(null)}
          />
        )}
        <p className="mt-5 flex items-center gap-2 text-xs text-stone-500">
          <Fingerprint size={15} /> Ledger hashes and transaction history are
          shown here for review.
        </p>
      </div>
    </AdminFrame>
  );
}

function ActivityLogsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const entryId = new URLSearchParams(location.search).get("entry");
  const [{ query, page, pageSize }, setList, changeListSection] = useAdminListHistory("activity-logs", { query: "", page: 0, pageSize: 10 });
  const setQuery = (value) => setList("query", value);
  const setPage = (value) => setList("page", value);
  const setPageSize = (value) => setList("pageSize", value);
  const [result, setResult] = useState(null);
  const [entryResult, setEntryResult] = useState(null);
  const search = query.trim();
  const requestKey = new URLSearchParams({ query: search, page, pageSize }).toString();
  const current = result?.key === requestKey ? result : null;
  const rows = current?.rows ?? [];
  const requestedEntry = entryResult?.id === entryId ? entryResult : null;
  const entry = requestedEntry?.data;
  const validEntryId = /^[1-9]\d*$/.test(entryId ?? "");
  const entryError = validEntryId ? requestedEntry?.error : "Log entry was not found.";

  useEffect(() => {
    if (entryId !== null) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api(`/api/admin/activity-logs?${requestKey}`, { signal: controller.signal })
        .then((data) => {
          if (!controller.signal.aborted) setResult({ ...data, key: requestKey });
        })
        .catch((error) => {
          if (!controller.signal.aborted) setResult({ key: requestKey, error: error.message });
        });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [entryId, requestKey]);

  useEffect(() => {
    if (entryId === null) return;
    window.scrollTo(0, 0);
    if (!validEntryId) return;
    const controller = new AbortController();
    api(`/api/admin/activity-logs/${encodeURIComponent(entryId)}`, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setEntryResult({ id: entryId, data });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setEntryResult({ id: entryId, error: error.message });
      });
    return () => controller.abort();
  }, [entryId, validEntryId]);

  function backToLogs() {
    if (location.state?.fromActivityLogs) navigate(-1);
    else navigate("/admin/activity-logs", { replace: true });
  }

  const actionBadge = (action) => (
    <span className="inline-block whitespace-nowrap rounded-md bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-700">
      {action}
    </span>
  );

  return (
    <AdminFrame title="Activity logs">
      <div className="mx-auto max-w-7xl p-5 sm:p-8">
        {entryId !== null ? (
          <>
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-2xl font-semibold">Log entry</h2>
              <button type="button" onClick={backToLogs} className="rounded-lg border bg-white px-4 py-2 text-sm font-medium hover:bg-stone-50">
                Back to logs
              </button>
            </div>
            <section className="rounded-2xl border border-stone-200 bg-white p-5 sm:p-6">
              {entry ? (
                <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-y-4">
                  <dt className="font-semibold">Account</dt>
                  <dd className="break-words text-stone-700">
                    {entry.account}
                    <p className="mt-0.5 text-xs capitalize text-stone-500">{entry.role || "Role unavailable"}</p>
                  </dd>
                  <dt className="font-semibold">Action</dt>
                  <dd>{actionBadge(entry.action)}</dd>
                  <dt className="font-semibold">Recorded</dt>
                  <dd className="text-stone-700">{fmtDateTime(entry.recordedAt, true)}</dd>
                  <dt className="font-semibold">IP address</dt>
                  <dd className="text-stone-700">{entry.ipAddress || "—"}</dd>
                  {entry.tenantName && (
                    <>
                      <dt className="font-semibold">Tenant</dt>
                      <dd className="break-words text-stone-700">{entry.tenantName}</dd>
                    </>
                  )}
                  {(entry.roomName || entry.relatedRoomName) && (
                    <>
                      <dt className="font-semibold">Room</dt>
                      <dd className="break-words text-stone-700">{entry.roomName || entry.relatedRoomName}</dd>
                    </>
                  )}
                  {entry.requestedRoomName && (
                    <>
                      <dt className="font-semibold">Requested room</dt>
                      <dd className="break-words text-stone-700">{entry.requestedRoomName}</dd>
                    </>
                  )}
                  <dt className="font-semibold">Details</dt>
                  <dd className="whitespace-pre-wrap break-words leading-6 text-stone-700">{entry.details || "No details recorded."}</dd>
                </dl>
              ) : (
                <p className="text-sm text-stone-600" role={entryError ? "alert" : "status"}>{entryError || "Loading log entry…"}</p>
              )}
            </section>
          </>
        ) : (
          <>
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-stone-500">Sign-ins, sign-outs, and changes made in the admin workspace.</p>
              <span className="inline-flex items-center gap-1.5 text-sm text-stone-500">
                <LockKeyhole size={14} aria-hidden="true" /> Read-only
              </span>
            </div>
            <section aria-label="Admin activity" className="overflow-hidden rounded-2xl border border-stone-200 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4">
                <label className="flex items-center gap-2 text-sm text-stone-500">
                  Show
                  <select value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(0); }} className="rounded-lg border px-3 py-2">
                    <option>10</option>
                    <option>25</option>
                    <option>50</option>
                  </select>
                </label>
                <label className="flex items-center gap-2 rounded-lg border px-3 py-2">
                  <Search size={15} className="text-stone-400" aria-hidden="true" />
                  <input value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} maxLength={200} aria-label="Search activity logs" placeholder="Search activity logs…" className="text-sm outline-none" />
                </label>
              </div>
              <div className="overflow-x-auto" aria-busy={!current}>
                <table className="w-full min-w-[1200px] text-left text-sm">
                  <colgroup>
                    {[12, 17, 32, 14, 16, 9].map((width, index) => (
                      <col key={index} style={{ width: `${width}%` }} />
                    ))}
                  </colgroup>
                  <thead className="border-b bg-stone-50 text-xs uppercase text-stone-500">
                    <tr>
                      {["Account", "Action", "Details", "IP address", "Recorded"].map((label) => (
                        <th key={label} scope="col" className="px-4 py-3">{label}</th>
                      ))}
                      <th scope="col"><span className="sr-only">View entry</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {rows.map((row) => (
                      <tr key={row.id} className="hover:bg-stone-50/70">
                        <td className="px-4 py-4">
                          <p className="font-medium">{row.account}</p>
                          <p className="mt-0.5 text-xs capitalize text-stone-500">{row.role || "Role unavailable"}</p>
                        </td>
                        <td className="px-4 py-4">{actionBadge(row.action)}</td>
                        <td className="px-4 py-4">
                          <p className="line-clamp-2 break-words text-stone-700">{row.details || "No details recorded."}</p>
                          {row.roomName && <p className="mt-1 break-words text-xs text-stone-500">{row.roomName}</p>}
                        </td>
                        <td className="px-4 py-4 text-stone-600">{row.ipAddress || "—"}</td>
                        <td className="whitespace-nowrap px-4 py-4 text-stone-600">{fmtDateTime(row.recordedAt)}</td>
                        <td className="px-4 py-4">
                          <Link to={`/admin/activity-logs?entry=${encodeURIComponent(row.id)}`} state={{ fromActivityLogs: true }} aria-label={`View log entry ${row.id}`} className="inline-flex rounded-lg border px-3 py-2 font-medium text-blue-700 hover:bg-blue-50">
                            View
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {rows.length === 0 && (
                  <p className="p-8 text-center text-sm text-stone-500" role={current?.error ? "alert" : "status"}>
                    {current?.error || (!current ? "Loading activity logs…" : search ? "No matching activity logs." : "No admin activity has been recorded yet.")}
                  </p>
                )}
              </div>
              <TablePagination label="Activity log pagination" page={current?.page ?? 0} pageSize={pageSize} total={current?.total ?? 0} onPageChange={(value) => changeListSection({ page: value })} busy={!current} />
            </section>
          </>
        )}
      </div>
    </AdminFrame>
  );
}

function StaffAccountsPage() {
  const [formVersion, setFormVersion] = useState(0);
  const { confirm } = useAdminInteractions();
  const [rows, setRows] = useState(null);
  const dialog = useRef(null);
  const [query, setQuery] = useState("");
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const endpoint = "/api/admin/staff-accounts";

  useEffect(() => {
    let active = true;
    let latest = 0;
    const refresh = async () => {
      const request = ++latest;
      try {
        const data = await api(endpoint, { cache: "no-store" });
        if (active && request === latest) { setRows(data); setError(""); }
      } catch (e) {
        if (active && request === latest) setError(e.message);
      }
    };
    refresh();
    const timer = window.setInterval(refresh, 5000);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [revision]);

  async function create(event) {
    event.preventDefault();
    if (busy) return;
    const data = Object.fromEntries(new FormData(event.currentTarget));
    if (data.password !== data.confirmPassword) {
      setFormError("The passwords do not match.");
      event.currentTarget.elements.confirmPassword.focus();
      return;
    }
    delete data.confirmPassword;
    setBusy(true);
    setFormError("");
    try {
      const approved = await confirm({
        title: "Create this staff account?",
        message: `Username: ${data.username.trim()}\nEmail: ${data.email.trim()}`,
        confirmLabel: "Create account",
      });
      if (!approved) return;
      await api(endpoint, { method: "POST", body: JSON.stringify(data) });
      dialog.current.close();
      setNotice("Staff account created.");
      setRevision(value => value + 1);
    } catch (e) {
      setFormError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function removeStaff(row) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      if (!(await confirm({ title: `Delete staff account ${row.username}?`,
        message: "This removes workspace access immediately. This action cannot be undone.",
        warning: true, confirmLabel: "Delete account", delayMs: 10_000 }))) return;
      await api(`${endpoint}/${row.id}`, { method: "DELETE" });
      setRows(current => current.filter(account => account.id !== row.id));
      setRevision(value => value + 1);
      setNotice("Staff account deleted.");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  const inputStyle = "mt-1 block w-full rounded-xl border border-stone-300 px-3 py-2";
  return (
    <AdminFrame title="Staff accounts">
      <div className="mx-auto max-w-7xl p-5 sm:p-8">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-stone-500">Staff accounts with workspace access.</p>
          <button className="inline-flex items-center gap-2 rounded-xl bg-emerald-900 px-4 py-2 text-white"
            onClick={() => { setFormError(""); setNotice(""); dialog.current.showModal(); }}>
            <Plus size={16} /> Create account
          </button>
        </div>
        {error && <p role="alert" className="mb-3 text-red-700">{error}</p>}
        {notice && <p role="status" className="mb-3 text-emerald-800">{notice}</p>}
        <DataTable rows={rows ?? []} query={query} onQueryChange={setQuery} spreadControls
          searchHint="Search staff accounts…" historySection="staff-accounts" paginationLabel="Staff account pagination"
          empty={rows ? "No staff accounts yet." : error || "Loading staff accounts…"}
          columns={[
            { key: "username", label: "Username", render: row => <span className="font-medium">{row.username}</span> },
            { key: "email", label: "Email" },
            { key: "status", label: "Status", render: row => <span className={`rounded-md px-2 py-1 text-xs font-semibold ${row.status === "Online" ? "bg-green-100 text-green-800" : "bg-stone-100 text-stone-500"}`}>{row.status}</span> },
            { key: "createdAt", label: "Created", center: true, render: row => fmtDateTime(row.createdAt) },
            { key: "actions", label: "Actions", center: true, render: row => <button type="button" disabled={busy}
              onClick={() => removeStaff(row)} aria-label={`Delete ${row.username}`} className="rounded-lg px-3 py-2 font-semibold text-red-700 hover:bg-red-50">Delete</button> },
          ]} />
        <dialog ref={dialog} aria-labelledby="staff-create-title"
          onClose={() => setFormVersion(version => version + 1)}
          onCancel={event => { if (busy) event.preventDefault(); }}
          className="fixed inset-0 m-auto max-h-[90dvh] w-[min(28rem,92vw)] overflow-y-auto rounded-2xl bg-white p-6 shadow-xl backdrop:bg-black/45">
          <form key={formVersion} onSubmit={create} className="grid gap-4">
            <h2 id="staff-create-title" className="text-xl font-semibold">Create staff account</h2>
            <label>Username<input className={inputStyle} name="username" maxLength={100} required /></label>
            <label>Email<input className={inputStyle} name="email" type="email" maxLength={255} required /></label>
            <PasswordField label="Password" className="block w-full rounded-xl border border-stone-300 py-2 pl-3 pr-12" name="password" minLength={8} maxLength={72} required />
            <PasswordField label="Confirm password" className="block w-full rounded-xl border border-stone-300 py-2 pl-3 pr-12" name="confirmPassword" required />
            {formError && <p role="alert" className="text-sm text-red-700">{formError}</p>}
            <div className="flex justify-end gap-3">
              <button type="button" disabled={busy} onClick={() => dialog.current.close()}>Cancel</button>
              <button disabled={busy} className="rounded-xl bg-emerald-900 px-4 py-2 text-white">{busy ? "Creating…" : "Create account"}</button>
            </div>
          </form>
        </dialog>
      </div>
    </AdminFrame>
  );
}

function AdminPage() {
  const location = useLocation();
  if (location.pathname.endsWith("/messages")) return <MessagesPage />;
  if (location.pathname.startsWith("/admin/tenants"))
    return <TenantPageEnhanced />;
  if (location.pathname.endsWith("/rooms")) return <RoomPage />;
  if (location.pathname.endsWith("/leases")) return <LeasePage />;
  if (location.pathname.endsWith("/billings")) return <BillingPage />;
  if (location.pathname.endsWith("/payments")) return <PaymentCenterPage />;
  if (location.pathname.endsWith("/ledger")) return <LedgerPage />;
  if (adminOnlyPages.includes(location.pathname) && localStorage.getItem("jolli_role") !== "admin")
    return <Navigate to="/admin" replace />;
  if (location.pathname === "/admin/staff-accounts") return <StaffAccountsPage />;
  if (location.pathname === "/admin/activity-logs") return <ActivityLogsPage />;
  return <Dashboard />;
}

export default function AdminWorkspace() {
  return (
    <AdminInteractionProvider>
      <AdminPage />
    </AdminInteractionProvider>
  );
}
