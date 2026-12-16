import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { api, apiUrl } from "../lib/api";

export default function RoomListingPhoto({ room }) {
  const [open, setOpen] = useState(false);
  const [failedThumbnail, setFailedThumbnail] = useState(null);

  return (
    <>
      <button
        type="button"
        aria-label={`View photos of ${room.name}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="block w-full cursor-zoom-in focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-700"
      >
        {failedThumbnail === room.imageUrl ? (
          <span className="block bg-stone-100 p-4 text-sm font-semibold text-emerald-900">View room photos</span>
        ) : (
          <img
            src={apiUrl(room.imageUrl)}
            alt={room.name}
            loading="lazy"
            className="aspect-[4/3] w-full object-cover"
            onError={() => setFailedThumbnail(room.imageUrl)}
          />
        )}
      </button>
      {open && <RoomPhotoDialog room={room} onClose={() => setOpen(false)} />}
    </>
  );
}

function RoomPhotoDialog({ room, onClose }) {
  const dialog = useRef(null);
  const touchStart = useRef(null);
  const [photos, setPhotos] = useState([room.imageUrl]);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [failedImage, setFailedImage] = useState(null);
  const image = photos[index];

  useLayoutEffect(() => {
    const preview = dialog.current;
    if (!preview.open) preview.showModal();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    api(`/api/public/rooms/${encodeURIComponent(room.roomTypeId)}/photos`, { signal: controller.signal })
      .then((images) => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(images)) throw new Error("Unexpected room photos response");
        setPhotos(images);
        setIndex(0);
        if (!images.length) setError("Room photos are no longer available.");
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("More room photos could not be loaded.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [room.roomTypeId]);

  function changePhoto(direction) {
    if (photos.length > 1) {
      setIndex((current) => (current + direction + photos.length) % photos.length);
    }
  }

  function completeSwipe(event) {
    const start = touchStart.current;
    touchStart.current = null;
    const end = event.changedTouches[0];
    if (!start || !end) return;
    const horizontal = end.clientX - start.clientX;
    if (Math.abs(horizontal) >= 45 && Math.abs(horizontal) > Math.abs(end.clientY - start.clientY)) {
      changePhoto(horizontal < 0 ? 1 : -1);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-label={`Room photos for ${room.name}`}
      onClose={onClose}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        changePhoto(event.key === "ArrowLeft" ? -1 : 1);
      }}
      className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden bg-transparent p-0 text-white backdrop:bg-black/80"
    >
      <div
        className="relative grid size-full touch-pan-y place-items-center"
        onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current.close();
        }}
        onTouchStart={(event) => { touchStart.current = event.touches[0]; }}
        onTouchEnd={completeSwipe}
        onTouchCancel={() => { touchStart.current = null; }}
      >
        <button
          type="button"
          aria-label="Close room photos"
          onClick={() => dialog.current.close()}
          className="absolute right-4 top-4 z-10 grid size-11 place-items-center rounded-full bg-white/20 hover:bg-white/30 sm:right-6 sm:top-6"
        >
          <X size={20} aria-hidden="true" />
        </button>
        {image && (failedImage === image ? (
          <p className="mx-16 rounded-lg bg-black/60 px-4 py-3 text-center text-sm">This room photo could not be loaded.</p>
        ) : (
          <img
            key={image}
            src={apiUrl(image)}
            alt={`${room.name}, photo ${index + 1}`}
            draggable={false}
            onError={() => setFailedImage(image)}
            className="max-h-[88dvh] max-w-[88vw] select-none rounded-lg object-contain shadow-2xl"
          />
        ))}
        {photos.length > 1 && [
          [-1, "Previous photo", ChevronLeft],
          [1, "Next photo", ChevronRight],
        ].map(([direction, label, Icon]) => (
          <button
            key={direction}
            type="button"
            aria-label={label}
            onClick={() => changePhoto(direction)}
            className={`absolute top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full bg-white/20 hover:bg-white/30 ${direction < 0 ? "left-3 sm:left-6" : "right-3 sm:right-6"}`}
          >
            <Icon size={25} aria-hidden="true" />
          </button>
        ))}
        <p role="status" className="absolute bottom-4 max-w-[85vw] rounded-full bg-black/60 px-3 py-1 text-center text-sm sm:bottom-5">
          {loading ? "Loading room photos…" : error || `${index + 1} / ${photos.length}`}
        </p>
      </div>
    </dialog>
  );
}
