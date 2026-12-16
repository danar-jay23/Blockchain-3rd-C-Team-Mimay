import { useEffect, useRef, useState } from "react";
import {
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import {
  ArrowRight,
  Building2,
  ChevronDown,
  Clock3,
  Leaf,
  LogOut,
  Mail,
  MapPin,
  ShieldCheck,
  Sparkles,
  UserRound,
  Wifi,
  X,
} from "lucide-react";
import { api, apiBlob, ROOMS_UPDATED_KEY, signOut as endSession } from "./lib/api";
import { readSessionToken, useSession } from "./lib/useSession";
import { AuthModal, RequireRole } from "./components/AuthPages";
import AdminWorkspace from "./components/AdminWorkspace";
import RoomApplicationDialog from "./components/RoomApplicationDialog";
import RoomListingPhoto from "./components/RoomListingPhoto";
import WebsiteProfile from "./components/WebsiteProfile";
import SignOutDialog from "./components/SignOutDialog";
import buildingPhoto from "./assets/jolli-bhauz-exterior.png";

const roomRateFormat = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
const roomRentPerTenant = (room) =>
  Math.round(Math.round(Number(room.monthlyRate || 0) * 100) / Math.max(1, Number(room.capacity || 1))) / 100;

function SiteHeader({ signedIn, token, onOpenAuth, onSignOut }) {
  const [profileOpen, setProfileOpen] = useState(false);
  const [avatarPhoto, setAvatarPhoto] = useState(null);
  const profileMenu = useRef(null);
  useEffect(() => {
    if (!profileOpen) return;
    function closeOutside(event) {
      if (!profileMenu.current?.contains(event.target)) setProfileOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [profileOpen]);
  const role = localStorage.getItem("jolli_role");
  const hasProfile = signedIn && ["tenant", "staff", "admin"].includes(role);
  const username = localStorage.getItem("jolli_username") || "Profile";
  useEffect(() => {
    if (!hasProfile) return;
    const controller = new AbortController();
    let url;
    const profileEndpoint = role === "tenant" ? "/api/profile" : "/api/profile/workspace";
    api(profileEndpoint, { cache: "no-store", signal: controller.signal })
      .then((profile) => profile.hasPhoto
        ? apiBlob("/api/profile/photo", { cache: "no-store", signal: controller.signal })
        : null)
      .then((photo) => {
        if (controller.signal.aborted || !photo) {
          if (!controller.signal.aborted) setAvatarPhoto(null);
          return;
        }
        url = URL.createObjectURL(photo);
        setAvatarPhoto({ token, url });
      })
      .catch(() => {
        if (!controller.signal.aborted) setAvatarPhoto(null);
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [hasProfile, role, token]);
  return (
    <header className="absolute inset-x-0 top-0 z-20 border-b border-white/15 text-white">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-4 sm:px-6 sm:py-5 lg:px-10">
        <Link to="/" className="flex shrink-0 items-center gap-2 sm:gap-3">
          <span className="grid size-9 place-items-center rounded-xl bg-white/15 sm:size-10 sm:rounded-2xl">
            <Building2 size={19} />
          </span>
          <span className="text-sm font-black tracking-[.12em] sm:text-lg">
            JOLLI BHAUZ
          </span>
        </Link>
        <nav className="hidden items-center gap-8 text-sm font-medium text-white/80 md:flex">
          <a href="#about" className="hover:text-white">
            About
          </a>
          <a href="#rooms" className="hover:text-white">
            Rooms
          </a>
          <a href="#amenities" className="hover:text-white">
            Amenities
          </a>
          <a href="#contact" className="hover:text-white">
            Contact
          </a>
        </nav>
        <div className="flex shrink-0 items-center gap-2">
          {hasProfile ? (
            <div ref={profileMenu} className="relative">
              <button
                onClick={() => setProfileOpen(!profileOpen)}
                className="flex items-center gap-2 rounded-full border border-white/30 px-2 py-1.5 sm:px-3 sm:py-2"
                aria-expanded={profileOpen}
              >
                <span className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-full bg-white/15">
                  {avatarPhoto?.token === token ? (
                    <img src={avatarPhoto.url} alt="" className="size-full object-cover" />
                  ) : (
                    <UserRound size={16} aria-hidden="true" />
                  )}
                </span>
                <span className="max-w-20 truncate text-xs font-semibold sm:max-w-32 sm:text-sm">
                  {username}
                </span>
                <ChevronDown size={15} />
              </button>
              {profileOpen && (
                <div className="absolute right-0 mt-2 w-52 overflow-hidden rounded-xl bg-white py-2 text-stone-800 shadow-xl">
                  <p className="border-b border-stone-100 px-4 py-2 text-xs text-stone-500">
                    Signed in as {username}
                  </p>
                  {role !== "tenant" && <Link to="/admin" className="block px-4 py-2.5 text-sm hover:bg-stone-50">Admin workspace</Link>}
                  <Link
                    to="/tenant"
                    onClick={() => setProfileOpen(false)}
                    className="block px-4 py-2.5 text-sm hover:bg-stone-50"
                  >
                    My profile
                  </Link>
                  <button
                    onClick={onSignOut}
                    className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm hover:bg-stone-50"
                  >
                    <LogOut size={15} /> Sign out
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                onClick={() => onOpenAuth("signup")}
                className="hidden rounded-full px-3 py-2 text-sm font-semibold hover:bg-white/10 sm:inline"
              >
                Sign up
              </button>
              <button
                onClick={() => onOpenAuth("login")}
                className="rounded-full border border-white/30 px-3 py-2 text-xs font-semibold hover:bg-white hover:text-emerald-950 sm:px-5 sm:py-2.5 sm:text-sm"
              >
                Sign in <ArrowRight className="ml-1 inline sm:ml-2" size={14} />
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

function Home() {
  const location = useLocation();
  const navigate = useNavigate();
  const [authMode, setAuthMode] = useState(location.state?.authModal || null);
  const { token, expired, syncSession } = useSession();
  const [redirectedAfterExpiry, setRedirectedAfterExpiry] = useState(Boolean(location.state?.sessionExpired));
  const signedIn = Boolean(token);
  const [rooms, setRooms] = useState([]);
  const [roomPage, setRoomPage] = useState(1);
  const [desktopRooms, setDesktopRooms] = useState(() => window.matchMedia("(min-width: 1024px)").matches);
  const [applicationRoom, setApplicationRoom] = useState(null);
  const [roomListVersion, setRoomListVersion] = useState(0);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [roomState, setRoomState] = useState("loading");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState(null);
  const buildingPhotoDialog = useRef(null);
  const roomsPerPage = desktopRooms ? 9 : 4;
  const roomPageCount = Math.ceil(rooms.length / roomsPerPage);
  const visibleRoomPage = Math.min(roomPage, Math.max(1, roomPageCount));
  const visibleRooms = rooms.slice((visibleRoomPage - 1) * roomsPerPage, visibleRoomPage * roomsPerPage);

  useEffect(() => {
    const query = window.matchMedia("(min-width: 1024px)");
    const update = () => setDesktopRooms(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  function changeRoomPage(nextPage) {
    setRoomPage(nextPage);
    document.getElementById("rooms")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function openAuth(mode) {
    setAuthMode(mode);
  }

  function closeAuth() {
    setAuthMode(null);
    if (readSessionToken()) {
      syncSession();
      setRedirectedAfterExpiry(false);
    }
  }

  async function signOut() {
    try {
      await endSession();
    } catch (error) {
      setNotice({ type: "error", text: error.message });
      return;
    }
    syncSession();
    setRedirectedAfterExpiry(false);
    navigate("/");
  }

  useEffect(() => {
    if (location.state?.authModal) {
      setAuthMode(location.state.authModal);
      setRedirectedAfterExpiry(Boolean(location.state.sessionExpired));
      navigate("/", { replace: true, state: null });
    }
  }, [location.state, navigate]);
  useEffect(() => {
    let request;
    const refresh = () => {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      api("/api/public/rooms", { cache: "no-store", signal: controller.signal })
        .then((data) => {
          if (controller.signal.aborted) return;
          if (!Array.isArray(data)) throw new Error("Invalid room listings response");
          setRooms(data);
          setRoomState("ready");
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setRoomState((state) => state === "ready" ? state : "error");
        });
    };
    const refreshVisible = () => {
      if (!document.hidden) refresh();
    };
    const onRoomUpdate = (event) => {
      if (event.storageArea === localStorage && event.key === ROOMS_UPDATED_KEY) refresh();
    };
    refresh();
    const interval = window.setInterval(refreshVisible, 10_000);
    window.addEventListener("focus", refreshVisible);
    window.addEventListener("pageshow", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    window.addEventListener("storage", onRoomUpdate);
    return () => {
      request?.abort();
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshVisible);
      window.removeEventListener("pageshow", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
      window.removeEventListener("storage", onRoomUpdate);
    };
  }, [roomListVersion]);

  useEffect(() => {
    if (notice?.type !== "success") return;
    const timer = window.setTimeout(() => setNotice(null), 3000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function submitInquiry(event) {
    event.preventDefault();
    setSending(true);
    setNotice(null);
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const payload = Object.fromEntries(form.entries());
    try {
      await api("/api/public/inquiries", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setNotice({ type: "success", text: "Your message has been sent." });
      formElement.reset();
    } catch (error) {
      setNotice({ type: "error", text: error.message });
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="bg-[#faf8f5]">
      <section className="relative min-h-[720px] overflow-hidden bg-[#133f32] text-white">
        <div
          className="absolute inset-0 opacity-25"
          style={{
            backgroundImage:
              "radial-gradient(circle at 70% 35%, #92bca0 0, transparent 30%),linear-gradient(120deg,transparent 45%,#d8bf9d 45.2%,transparent 45.7%),linear-gradient(35deg,transparent 59%,#f4ead9 59.2%,transparent 59.7%)",
          }}
        />
        <div className="absolute -right-28 top-32 size-[560px] rounded-full border border-white/15" />
        <div className="absolute -right-8 top-52 size-[420px] rounded-full border border-white/15" />
        <SiteHeader
          key={signedIn ? "signed-in" : "signed-out"}
          signedIn={signedIn}
          token={token}
          onOpenAuth={openAuth}
          onSignOut={() => setConfirmSignOut(true)}
        />
        <div className="relative mx-auto grid max-w-7xl items-center gap-12 px-6 pb-24 pt-36 lg:grid-cols-[1fr_.8fr] lg:gap-14 lg:px-10 lg:pb-32 lg:pt-48">
          <div>
            <div className="mb-7 inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-4 py-2 text-xs font-semibold uppercase tracking-[.15em]">
              <Sparkles size={14} aria-hidden="true" /> Jolli BHauz
            </div>
            <h1 className="max-w-3xl text-5xl font-semibold leading-[1.06] tracking-tight sm:text-6xl xl:text-7xl">
              A little space
              <br />
              to{" "}
              <span className="font-serif italic text-[#d6c6a8]">
                feel at home.
              </span>
            </h1>
            <p className="mt-7 max-w-xl text-lg leading-8 text-white/70">
              Thoughtful long-term rooms for students, reviewees, and working
              tenants. Practical spaces, a quiet neighborhood, and room to
              settle in.
            </p>
            <div className="mt-9 flex flex-wrap gap-3">
              <a
                href="#rooms"
                className="rounded-full bg-[#f0e8da] px-6 py-3.5 font-semibold text-[#173f33] hover:bg-white"
              >
                Explore rooms <ArrowRight className="ml-2 inline" size={17} />
              </a>
              <a
                href="#contact"
                className="rounded-full border border-white/25 px-6 py-3.5 font-semibold hover:bg-white/10"
              >
                Send a message
              </a>
            </div>
            <div className="mt-12 flex items-center gap-3 text-sm text-white/60">
              <MapPin size={16} /> 5 minutes from centro
            </div>
          </div>
          <div className="relative w-full">
            <button
              type="button"
              aria-label="View Jolli BHauz building photo"
              aria-haspopup="dialog"
              onClick={() => buildingPhotoDialog.current?.showModal()}
              className="block w-full cursor-zoom-in rounded-[2rem] text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
            >
              <img
                src={buildingPhoto}
                alt="Jolli BHauz building exterior"
                width={1546}
                height={1017}
                fetchPriority="high"
                className="aspect-[4/3] w-full rounded-[2rem] object-cover object-left shadow-2xl shadow-black/20"
              />
            </button>
            <div className="absolute -bottom-7 right-3 rounded-2xl bg-[#faf8f5] p-3 text-[#243b30] shadow-xl sm:right-6 sm:p-5">
              <div className="flex items-center gap-3">
                <span className="grid size-11 place-items-center rounded-xl bg-[#e4eee6] text-[#286249]">
                  <ShieldCheck size={21} />
                </span>
                <div>
                  <p className="font-bold">A place to settle in</p>
                  <p className="mt-1 text-xs text-stone-500">
                    Welcoming tenants since 2018
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section
        id="about"
        className="mx-auto grid max-w-7xl gap-10 px-6 py-24 lg:grid-cols-[.8fr_1.2fr] lg:px-10 lg:py-32"
      >
        <div>
          <p className="text-xs font-bold uppercase tracking-[.22em] text-emerald-800">
            More than a place to sleep
          </p>
          <h2 className="mt-5 max-w-lg font-serif text-4xl leading-tight sm:text-5xl">
            A home base for
            <br />
            <span className="italic text-emerald-800">what comes next.</span>
          </h2>
        </div>
        <div className="max-w-2xl text-lg leading-8 text-stone-600">
          <p>
            Jolli BHauz is designed around practical long-term renting. Each
            room makes the most of its footprint with comfortable layouts and
            useful storage for students and working tenants.
          </p>
          <div className="mt-9 grid grid-cols-2 gap-7 border-t border-stone-200 pt-7">
            <div>
              <p className="text-3xl font-semibold text-stone-900">
                Since 2018
              </p>
              <p className="mt-2 text-sm">Trusted by long-term tenants</p>
            </div>
            <div>
              <p className="text-3xl font-semibold text-stone-900">24 / 7</p>
              <p className="mt-2 text-sm">Secure property access</p>
            </div>
          </div>
        </div>
      </section>

      <section id="amenities" className="bg-[#eff1e9] py-20 lg:py-28">
        <div className="mx-auto max-w-7xl px-6 lg:px-10">
          <div className="flex flex-col justify-between gap-5 md:flex-row md:items-end">
            <div>
              <p className="text-xs font-bold uppercase tracking-[.22em] text-emerald-800">
                Everything you need, right at home
              </p>
              <h2 className="mt-4 font-serif text-4xl sm:text-5xl">
                The little things matter.
              </h2>
            </div>
            <p className="max-w-sm text-stone-600">
              Designed for everyday comfort, study time, and the rhythm of a
              busy week.
            </p>
          </div>
          <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              [
                Wifi,
                "Fast WiFi",
                "Stay connected for classes, research, calls, and work.",
              ],
              [
                Building2,
                "Parking space",
                "On-site space for tenants with motorcycles or vehicles.",
              ],
              [
                Leaf,
                "Shared kitchen",
                "A practical spot for simple meals and daily routines.",
              ],
              [
                ShieldCheck,
                "Secure property",
                "Gated property management with CCTV.",
              ],
            ].map(([Icon, title, body]) => (
              <article key={title} className="rounded-3xl bg-white p-7">
                <span className="grid size-12 place-items-center rounded-2xl bg-[#e7efe7] text-emerald-900">
                  <Icon size={22} />
                </span>
                <h3 className="mt-7 text-lg font-bold">{title}</h3>
                <p className="mt-2 text-sm leading-6 text-stone-500">{body}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section
        id="rooms"
        className="mx-auto max-w-7xl px-4 pt-12 pb-20 sm:px-6 sm:py-20 lg:px-10 lg:py-32"
      >
        <div className="flex items-end justify-between gap-5">
          <div>
            <p className="text-xs font-bold uppercase tracking-[.22em] text-emerald-800">
              Choose a room
            </p>
            <h2 className="mt-4 font-serif text-4xl sm:text-5xl">
              Room to make your own.
            </h2>
          </div>
          <span className="hidden text-sm text-stone-500 sm:block">
            Availability is updated by our team
          </span>
        </div>
        {roomState === "loading" && (
          <p className="mt-10 text-stone-500">Loading rooms…</p>
        )}
        {roomState === "error" && (
          <p className="mt-10 rounded-2xl bg-white p-6 text-stone-600">
            Room listings are temporarily unavailable. Please contact us for
            current availability.
          </p>
        )}
        {roomState === "ready" && rooms.length === 0 && (
          <p className="mt-10 rounded-2xl bg-white p-6 text-stone-600">
            No rooms are available right now. Contact us about upcoming availability.
          </p>
        )}
        {rooms.length > 0 && (<>
          <div className="mt-6 grid grid-cols-2 gap-x-3 gap-y-8 sm:mt-10 sm:gap-6 lg:grid-cols-3">
            {visibleRooms.map((room) => (
              <article
                key={room.roomTypeId}
                className="overflow-hidden rounded-3xl bg-white shadow-sm"
              >
                {room.imageUrl && <RoomListingPhoto room={room} />}
                <div className="p-3 sm:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-2 sm:gap-3">
                    <h3 className="break-words text-base font-bold sm:text-xl">{room.name}</h3>
                    <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-900">
                      {room.availableRooms} {room.availableRooms === 1 ? "space" : "spaces"} open
                    </span>
                  </div>
                  {room.description && (
                    <p className="mt-3 whitespace-pre-line break-words text-sm leading-6 text-stone-500">
                      {room.description}
                    </p>
                  )}
                  <div className="mt-2 flex flex-wrap items-end justify-between gap-2 border-t border-stone-100 pt-2 sm:mt-5 sm:gap-3 sm:pt-4">
                    <span className="text-sm text-stone-500">
                      Up to {room.capacity} tenant
                      {room.capacity === 1 ? "" : "s"}
                    </span>
                    <div className="ml-auto flex flex-col items-end gap-1 sm:gap-2">
                      <button
                        type="button"
                        aria-haspopup="dialog"
                        onClick={() => setApplicationRoom(room)}
                        className="rounded-full bg-emerald-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-800 sm:px-4 sm:py-2"
                      >
                        Avail
                      </button>
                      <span className="break-words text-sm font-bold sm:text-base">
                        {roomRateFormat.format(roomRentPerTenant(room))}
                        <span className="font-normal text-stone-500"> / mo</span>
                      </span>
                    </div>
                  </div>
                </div>
              </article>
            ))}
          </div>
          {roomPageCount > 1 && (
            <nav aria-label="Room pages" className="mt-8 flex flex-wrap items-center justify-end gap-3 text-sm">
              <span className="text-stone-600">Page {visibleRoomPage} of {roomPageCount}</span>
              <button type="button" disabled={visibleRoomPage === 1}
                onClick={() => changeRoomPage(visibleRoomPage - 1)}
                className="rounded-full border border-emerald-900 px-4 py-2 font-semibold text-emerald-900 disabled:cursor-not-allowed disabled:opacity-40">
                Previous
              </button>
              <button type="button" disabled={visibleRoomPage === roomPageCount}
                onClick={() => changeRoomPage(visibleRoomPage + 1)}
                className="rounded-full bg-emerald-900 px-4 py-2 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40">
                Next
              </button>
            </nav>
          )}
        </>)}
      </section>

      <section id="contact" className="bg-[#173f33] py-20 text-white lg:py-28">
        <div className="mx-auto grid max-w-7xl gap-12 px-6 lg:grid-cols-2 lg:px-10">
          <div>
            <p className="text-xs font-bold uppercase tracking-[.22em] text-[#c5d8c8]">
              Ask about availability
            </p>
            <h2 className="mt-4 max-w-lg font-serif text-4xl leading-tight sm:text-5xl">
              Tell us what you’re looking for.
            </h2>
            <p className="mt-6 max-w-md leading-7 text-white/65">
              Share your preferred room type and target move-in date. We’ll
              reply with rates and viewing details.
            </p>
            <div className="mt-10 space-y-4 text-sm text-white/80">
              <p className="flex items-center gap-3">
                <MapPin size={17} /> Daet, Camarines Norte
              </p>
              <p className="flex items-center gap-3">
                <Mail size={17} /> Mikesalen29@yahoo.com
              </p>
              <p className="flex items-center gap-3">
                <Clock3 size={17} /> Daily, 9:00 AM – 8:00 PM
              </p>
            </div>
          </div>
          <form
            onSubmit={submitInquiry}
            className="rounded-3xl bg-white p-7 text-stone-900 sm:p-9"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-semibold">
                Full name
                <input
                  name="fullName"
                  required
                  className="mt-2 w-full rounded-xl border border-stone-200 px-4 py-3 font-normal outline-none focus:border-emerald-700"
                  placeholder="Your name"
                />
              </label>
              <label className="text-sm font-semibold">
                Contact number
                <input
                  name="phone"
                  type="tel"
                  inputMode="numeric"
                  maxLength={11}
                  pattern="[0-9]{0,11}"
                  onInput={(event) => {
                    event.currentTarget.value = event.currentTarget.value
                      .replace(/\D/g, "")
                      .slice(0, 11);
                  }}
                  className="mt-2 w-full rounded-xl border border-stone-200 px-4 py-3 font-normal outline-none focus:border-emerald-700"
                  placeholder="09xxxxxxxxx"
                />
              </label>
            </div>
            <label className="mt-4 block text-sm font-semibold">
              Email address
              <input
                name="email"
                type="email"
                className="mt-2 w-full rounded-xl border border-stone-200 px-4 py-3 font-normal outline-none focus:border-emerald-700"
                placeholder="you@example.com"
              />
            </label>
            <label className="mt-4 block text-sm font-semibold">
              Tenant type
              <input
                name="tenantTypeOrConcern"
                className="mt-2 w-full rounded-xl border border-stone-200 px-4 py-3 font-normal outline-none focus:border-emerald-700"
                placeholder="Student, working tenant…"
              />
            </label>
            <label className="mt-4 block text-sm font-semibold">
              Message
              <textarea
                name="message"
                required
                rows="4"
                className="mt-2 w-full resize-y rounded-xl border border-stone-200 px-4 py-3 font-normal outline-none focus:border-emerald-700"
                placeholder="Preferred room and move-in date"
              />
            </label>
            {notice && (
              <p
                role={notice.type === "success" ? "status" : "alert"}
                className={`mt-4 rounded-xl p-3 text-sm ${notice.type === "success" ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-800"}`}
              >
                {notice.text}
              </p>
            )}
            <button
              disabled={sending}
              className="mt-5 w-full rounded-full bg-emerald-900 px-6 py-3.5 font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              {sending ? "Sending…" : "Send message"}{" "}
              <ArrowRight className="ml-2 inline" size={16} />
            </button>
            <p className="mt-4 text-center text-xs text-stone-500">
              We typically reply within 2–4 hours.
            </p>
          </form>
        </div>
      </section>
      {applicationRoom && (
        <RoomApplicationDialog
          key={token ?? "guest"}
          room={applicationRoom}
          signedInTenant={signedIn && localStorage.getItem("jolli_role") === "tenant"}
          onSubmitted={() => setRoomListVersion((version) => version + 1)}
          onClose={() => setApplicationRoom(null)}
        />
      )}
      {confirmSignOut && <SignOutDialog onClose={() => setConfirmSignOut(false)} onConfirm={signOut} />}
      <dialog
        ref={buildingPhotoDialog}
        aria-label="Jolli BHauz building photo"
        className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden bg-transparent p-0 text-white backdrop:bg-black/80"
      >
        <div
          className="relative grid size-full place-items-center p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget) buildingPhotoDialog.current?.close();
          }}
        >
          <button
            type="button"
            aria-label="Close building photo"
            onClick={() => buildingPhotoDialog.current?.close()}
            className="absolute right-4 top-4 z-10 grid size-11 place-items-center rounded-full bg-white/20 hover:bg-white/30 sm:right-6 sm:top-6"
          >
            <X size={20} aria-hidden="true" />
          </button>
          <img
            src={buildingPhoto}
            alt="Jolli BHauz building exterior"
            width={1546}
            height={1017}
            className="max-h-[88dvh] max-w-[92vw] rounded-lg object-contain shadow-2xl"
          />
        </div>
      </dialog>
      <footer className="px-6 py-7 text-center text-sm text-stone-500">
        © 2026 Jolli BHauz · Daet, Camarines Norte
      </footer>
      {authMode && (
        <AuthModal
          key={authMode}
          initialMode={authMode}
          sessionExpired={!signedIn && (expired || redirectedAfterExpiry)}
          onClose={closeAuth}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route
        path="/login"
        element={<Navigate to="/" replace state={{ authModal: "login" }} />}
      />
      <Route
        path="/signup"
        element={<Navigate to="/" replace state={{ authModal: "signup" }} />}
      />
      <Route
        path="/admin/login"
        element={<Navigate to="/" replace state={{ authModal: "login" }} />}
      />
      <Route
        path="/tenant"
        element={
          <RequireRole role={["tenant", "staff", "admin"]}>
            <WebsiteProfile />
          </RequireRole>
        }
      />
      <Route
        path="/admin/*"
        element={
          <RequireRole role={["admin", "staff"]}>
            <AdminWorkspace />
          </RequireRole>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
