"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Brush,
  Check,
  Eraser,
  Layers,
  Loader2,
  Pencil,
  Redo2,
  ScanText,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

interface TitleBand {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  method: string;
}

interface TitleTreatmentStudioProps {
  assetId: string;
  assetTitle: string;
  posterUrl: string | null;
  onSaved: (url: string | null) => void;
}

type Box = { x: number; y: number; w: number; h: number };
type Step = "source" | "extract" | "refine" | "place";
type RefineTool = "erase" | "restore";

interface SavedTreatmentParams {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  mode?: string;
  feather?: number;
  threshold?: number | null;
  declutter?: number;
  display?: { scale?: number; x?: number | null; y?: number | null; w?: number | null };
}

const DECLUTTER_LABELS = ["Off", "Light", "Strong", "Max"];

// Placement coordinate from saved meta: number in range, else site default.
function asDisplayCoord(raw: unknown, min: number, max: number): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  return Math.min(max, Math.max(min, raw));
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not load overlay image"));
    img.src = src;
  });
}

/**
 * Title-treatment studio (Metadata tab only), rebuilt as a 4-step funnel:
 *
 *   1. Source  — existing overlay (edit values) or upload a poster + detect
 *   2. Extract — candidates, cut box, keying dials incl. declutter, preview
 *   3. Refine  — pixel tools: eraser + restore brushes, zoom, undo, save
 *   4. Place   — size/position on the real card, apply, remove
 *
 * The extractor proposes; the eraser canvas disposes. No background remnant
 * survives an admin with a brush.
 */
export function TitleTreatmentStudio({ assetId, assetTitle, posterUrl, onSaved }: TitleTreatmentStudioProps) {
  const [step, setStep] = useState<Step>("source");
  const [verticalFile, setVerticalFile] = useState<File | null>(null);
  const [verticalPreview, setVerticalPreview] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);
  const [box, setBox] = useState<Box>({ x: 0.1, y: 0.7, w: 0.8, h: 0.2 });
  const [mode, setMode] = useState<"keyed" | "flat">("keyed");
  const [feather, setFeather] = useState(1);
  // Cleanup threshold (color-distance split point): null = automatic Otsu.
  const [cleanup, setCleanup] = useState<number | null>(null);
  // Remnant declutter (0-3): higher levels judge large background remnants
  // by letterform shape instead of exempting giants, and raise the noise
  // floor. The dial the extractor always punted to — now real.
  const [declutter, setDeclutter] = useState(0);
  const [displayScale, setDisplayScale] = useState(1);
  const [displayX, setDisplayX] = useState<number | null>(null);
  const [displayY, setDisplayY] = useState<number | null>(null);
  const [displayW, setDisplayW] = useState<number | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [currentUrl, setCurrentUrl] = useState<string | null>(null);
  const [savedParams, setSavedParams] = useState<SavedTreatmentParams | null>(null);
  const [busy, setBusy] = useState<"detect" | "preview" | "save" | "edit" | "apply" | "refine" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applyOk, setApplyOk] = useState(false);
  const previewTimer = useRef<number | null>(null);
  const verticalInputRef = useRef<HTMLInputElement | null>(null);
  // onSaved is an unstable inline closure from the parent — route it through
  // a ref so editor state (sliders!) survives unrelated parent re-renders.
  const onSavedRef = useRef(onSaved);
  useEffect(() => {
    onSavedRef.current = onSaved;
  });

  // ---- refine-canvas session -------------------------------------------
  const [refineTool, setRefineTool] = useState<RefineTool>("erase");
  const [brushSize, setBrushSize] = useState(36);
  const [zoom, setZoom] = useState(1);
  const [refineBg, setRefineBg] = useState<"poster" | "checker">("poster");
  const [refineReady, setRefineReady] = useState(false);
  const [refineDirty, setRefineDirty] = useState(false);
  // Display size at zoom 1, computed in JS from the working pixels — CSS
  // max-fits proved unreliable here, so the canvas gets explicit pixel
  // dims (brush mapping reads the rect, so accuracy is unaffected).
  const [refineBase, setRefineBase] = useState<{ w: number; h: number } | null>(null);
  const [refineDims, setRefineDims] = useState<{ w: number; h: number } | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const editCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pristineRef = useRef<HTMLCanvasElement | null>(null);
  const stampRef = useRef<HTMLCanvasElement | null>(null);
  const undoRef = useRef<ImageData[]>([]);
  const redoRef = useRef<ImageData[]>([]);
  const drawingRef = useRef<{ lastX: number; lastY: number; pointerId: number } | null>(null);
  const ownedBlobRef = useRef<string | null>(null);

  const loadCurrent = useCallback(async () => {
    try {
      const res = await fetch(`/api/v3/assets/${assetId}/title-treatment`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { url: string | null; params?: SavedTreatmentParams | null };
      setCurrentUrl(data.url);
      setSavedParams(data.params ?? null);
      const scale = data.params?.display?.scale;
      if (typeof scale === "number" && Number.isFinite(scale)) {
        setDisplayScale(Math.min(1, Math.max(0.4, scale)));
      }
      setDisplayX(asDisplayCoord(data.params?.display?.x, -25, 100));
      setDisplayY(asDisplayCoord(data.params?.display?.y, -25, 100));
      setDisplayW(asDisplayCoord(data.params?.display?.w, 10, 100));
      onSavedRef.current(data.url);
    } catch {
      // ignore
    }
  }, [assetId]);

  useEffect(() => {
    setStep("source");
    setVerticalFile(null);
    setVerticalPreview(null);
    setToken(null);
    setPreviewUrl(null);
    setSavedParams(null);
    setDisplayScale(1);
    setDisplayX(null);
    setDisplayY(null);
    setDisplayW(null);
    setCleanup(null);
    setDeclutter(0);
    setApplyOk(false);
    setError(null);
    setRefineReady(false);
    setRefineDirty(false);
    setRefineBase(null);
    setRefineDims(null);
    undoRef.current = [];
    redoRef.current = [];
    setCanUndo(false);
    setCanRedo(false);
    if (ownedBlobRef.current) {
      URL.revokeObjectURL(ownedBlobRef.current);
      ownedBlobRef.current = null;
    }
    void loadCurrent();
    return () => {
      if (previewTimer.current) window.clearTimeout(previewTimer.current);
    };
  }, [assetId, loadCurrent]);

  useEffect(() => {
    if (!verticalFile) {
      setVerticalPreview(null);
      return;
    }
    const url = URL.createObjectURL(verticalFile);
    setVerticalPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [verticalFile]);

  // Detect-phase progress inside the button itself: real upload bytes
  // first (0→1), then an honest indeterminate shimmer while the server
  // analyzes (the endpoint streams no progress events, so anything
  // percentage-shaped there would be theater).
  const [detectProgress, setDetectProgress] = useState<number | null>(null);
  const [detectAnalyzing, setDetectAnalyzing] = useState(false);

  const handleDetect = useCallback(async () => {
    if (!verticalFile) return;
    setBusy("detect");
    setError(null);
    setDetectProgress(0);
    setDetectAnalyzing(false);
    try {
      const form = new FormData();
      form.append("image", verticalFile);
      const data = await new Promise<{
        token: string;
        width: number;
        height: number;
        bands: TitleBand[];
      }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", `/api/v3/assets/${assetId}/title-treatment/detect`);
        xhr.responseType = "json";
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable && event.total > 0) {
            setDetectProgress(Math.max(0, Math.min(1, event.loaded / event.total)));
          }
        };
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300 && xhr.response) {
            resolve(xhr.response);
          } else {
            reject(new Error(`Detect failed: HTTP ${xhr.status}`));
          }
        };
        xhr.onerror = () => reject(new Error("Detect failed: network error"));
        xhr.onabort = () => reject(new Error("Detect cancelled"));
        xhr.upload.onload = () => setDetectAnalyzing(true);
        xhr.send(form);
      });
      setDetectProgress(1);
      setToken(data.token);
      setImgSize({ w: data.width, h: data.height });
      if (data.bands.length > 0) {
        const best = data.bands[0];
        setBox({ x: best.x, y: best.y, w: best.w, h: best.h });
      }
      setStep("extract");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Detect failed");
    } finally {
      setBusy(null);
      setDetectAnalyzing(false);
      window.setTimeout(() => setDetectProgress(null), 600);
    }
  }, [verticalFile, assetId]);

  const refreshPreview = useCallback(async () => {
    if (!token) return;
    setBusy("preview");
    try {
      const res = await fetch(`/api/v3/assets/${assetId}/title-treatment/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, ...box, mode, feather, threshold: cleanup, declutter }),
      });
      if (!res.ok) throw new Error(`Preview failed: HTTP ${res.status}`);
      const blob = await res.blob();
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return URL.createObjectURL(blob);
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Preview failed");
    } finally {
      setBusy(null);
    }
  }, [token, assetId, box, mode, feather, cleanup, declutter]);

  // Debounced live preview as the box/params change.
  useEffect(() => {
    if (!token) return;
    if (previewTimer.current) window.clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(() => void refreshPreview(), 450);
    return () => {
      if (previewTimer.current) window.clearTimeout(previewTimer.current);
    };
  }, [token, box, mode, feather, cleanup, declutter, refreshPreview]);

  const handleSave = useCallback(async () => {
    if (!token) return;
    setBusy("save");
    setError(null);
    try {
      const res = await fetch(`/api/v3/assets/${assetId}/title-treatment/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          ...box,
          mode,
          feather,
          threshold: cleanup,
          declutter,
          display_scale: displayScale,
          display_x: displayX,
          display_y: displayY,
          display_w: displayW,
        }),
      });
      if (!res.ok) throw new Error(`Save failed: HTTP ${res.status}`);
      const data = (await res.json()) as { url: string };
      setCurrentUrl(data.url);
      onSavedRef.current(data.url);
      void loadCurrent();
      setStep("place");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Save failed");
    } finally {
      setBusy(null);
    }
  }, [token, assetId, box, mode, feather, cleanup, declutter, displayScale, displayX, displayY, displayW, loadCurrent]);

  const handleApplyPlacement = useCallback(async () => {
    setBusy("apply");
    setError(null);
    setApplyOk(false);
    try {
      const res = await fetch(`/api/v3/assets/${assetId}/title-treatment/display`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scale: displayScale, x: displayX, y: displayY, w: displayW }),
      });
      if (!res.ok) throw new Error(`Apply failed: HTTP ${res.status}`);
      const data = (await res.json()) as { url: string | null; params?: SavedTreatmentParams | null };
      setSavedParams(data.params ?? null);
      setApplyOk(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Apply failed");
    } finally {
      setBusy(null);
    }
  }, [assetId, displayScale, displayX, displayY, displayW]);

  const placementSummary = (() => {
    const parts: string[] = [];
    if (displayX != null) parts.push(`left ${Math.round(displayX)}%`);
    if (displayY != null) parts.push(`bottom ${Math.round(displayY)}%`);
    if (displayW != null) parts.push(`width ${Math.round(displayW)}%`);
    return parts.length > 0 ? ` · at ${parts.join(" ")}` : "";
  })();
  const savedScale = (() => {
    const raw = savedParams?.display?.scale;
    return typeof raw === "number" && Number.isFinite(raw)
      ? Math.min(1, Math.max(0.4, raw))
      : 1;
  })();
  const savedCoord = (raw: unknown, fallback: number | null) =>
    asDisplayCoord(raw, 0, 100) ?? fallback;
  const placementDirty =
    Math.abs(displayScale - savedScale) > 0.005 ||
    (displayX ?? savedCoord(savedParams?.display?.x, null)) !== savedCoord(savedParams?.display?.x, null) ||
    (displayY ?? savedCoord(savedParams?.display?.y, null)) !== savedCoord(savedParams?.display?.y, null) ||
    (displayW ?? savedCoord(savedParams?.display?.w, null)) !== savedCoord(savedParams?.display?.w, null);
  useEffect(() => {
    if (placementDirty) setApplyOk(false);
  }, [placementDirty]);

  const handleRemove = useCallback(async () => {
    try {
      await fetch(`/api/v3/assets/${assetId}/title-treatment`, { method: "DELETE" });
    } catch {
      // ignore
    }
    setCurrentUrl(null);
    setSavedParams(null);
    onSavedRef.current(null);
  }, [assetId]);

  const handleEditExisting = useCallback(async () => {
    setBusy("edit");
    setError(null);
    try {
      const res = await fetch(`/api/v3/assets/${assetId}/title-treatment/edit-token`, {
        method: "POST",
      });
      if (res.status === 404) {
        throw new Error("No editable source stored for this title — upload the poster below to rebuild it.");
      }
      if (!res.ok) throw new Error(`Edit failed: HTTP ${res.status}`);
      const data = (await res.json()) as { token: string; width: number; height: number; bands: TitleBand[] };
      setToken(data.token);
      setImgSize({ w: data.width, h: data.height });
      const saved = savedParams;
      if (
        saved &&
        [saved.x, saved.y, saved.w, saved.h].every((v) => typeof v === "number") &&
        (saved.x as number) >= 0 && (saved.y as number) >= 0 &&
        (saved.w as number) > 0 && (saved.h as number) > 0
      ) {
        setBox({ x: saved.x as number, y: saved.y as number, w: saved.w as number, h: saved.h as number });
      } else if (data.bands.length > 0) {
        const best = data.bands[0];
        setBox({ x: best.x, y: best.y, w: best.w, h: best.h });
      }
      if (saved?.mode === "keyed" || saved?.mode === "flat") setMode(saved.mode);
      if (typeof saved?.feather === "number") setFeather(saved.feather);
      setCleanup(
        typeof saved?.threshold === "number" && Number.isFinite(saved.threshold)
          ? Math.min(1000, Math.max(0, saved.threshold))
          : null
      );
      if (typeof saved?.declutter === "number" && Number.isFinite(saved.declutter)) {
        setDeclutter(Math.min(3, Math.max(0, Math.round(saved.declutter))));
      }
      if (typeof saved?.display?.scale === "number" && Number.isFinite(saved.display.scale)) {
        setDisplayScale(Math.min(1, Math.max(0.4, saved.display.scale)));
      }
      setDisplayX(asDisplayCoord(saved?.display?.x, -25, 100));
      setDisplayY(asDisplayCoord(saved?.display?.y, -25, 100));
      setDisplayW(asDisplayCoord(saved?.display?.w, 10, 100));
      setStep("extract");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Edit failed");
    } finally {
      setBusy(null);
    }
  }, [assetId, savedParams]);

  // ---- refine canvas ----------------------------------------------------
  // Eraser paints transparency out; restore paints the pristine extraction
  // back in. Both stamp a soft radial sprite along the pointer path.

  const canvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = editCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const brushSprite = (size: number): HTMLCanvasElement => {
    const side = Math.max(1, Math.ceil(size));
    const sprite = document.createElement("canvas");
    sprite.width = side;
    sprite.height = side;
    const ctx = sprite.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      const gradient = ctx.createRadialGradient(side / 2, side / 2, 0, side / 2, side / 2, side / 2);
      gradient.addColorStop(0, "rgba(0,0,0,1)");
      gradient.addColorStop(0.65, "rgba(0,0,0,0.85)");
      gradient.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, side, side);
    }
    return sprite;
  };

  const pushUndo = () => {
    const canvas = editCanvasRef.current;
    const ctx = canvas?.getContext("2d", { willReadFrequently: true });
    if (!canvas || !ctx) return;
    try {
      undoRef.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
      if (undoRef.current.length > 12) undoRef.current.shift();
      redoRef.current = [];
      setCanUndo(true);
      setCanRedo(false);
    } catch {
      // ignore tainted/oversized canvas reads
    }
  };

  const stampAt = (x: number, y: number) => {
    const canvas = editCanvasRef.current;
    const pristine = pristineRef.current;
    const ctx = canvas?.getContext("2d", { willReadFrequently: true });
    if (!canvas || !ctx || !pristine) return;
    const size = Math.max(2, brushSize);
    if (refineTool === "erase") {
      ctx.save();
      ctx.globalCompositeOperation = "destination-out";
      ctx.drawImage(stampRef.current ?? brushSprite(size), x - size / 2, y - size / 2, size, size);
      ctx.restore();
    } else {
      // Restore: stamp the pristine pixels through a soft mask.
      const temp = document.createElement("canvas");
      temp.width = temp.height = Math.ceil(size);
      const tctx = temp.getContext("2d", { willReadFrequently: true });
      if (!tctx) return;
      const sx = Math.max(0, Math.floor(x - size / 2));
      const sy = Math.max(0, Math.floor(y - size / 2));
      const sw = Math.min(Math.ceil(size), canvas.width - sx, pristine.width - sx);
      const sh = Math.min(Math.ceil(size), canvas.height - sy, pristine.height - sy);
      if (sw <= 0 || sh <= 0) return;
      tctx.drawImage(pristine, sx, sy, sw, sh, 0, 0, sw, sh);
      tctx.globalCompositeOperation = "destination-in";
      tctx.drawImage(stampRef.current ?? brushSprite(size), 0, 0, sw, sh);
      ctx.drawImage(temp, sx, sy);
    }
  };

  const stampAlong = (fromX: number, fromY: number, toX: number, toY: number) => {
    const spacing = Math.max(2, brushSize / 5);
    const dist = Math.hypot(toX - fromX, toY - fromY);
    const steps = Math.max(1, Math.ceil(dist / spacing));
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      stampAt(fromX + (toX - fromX) * t, fromY + (toY - fromY) * t);
    }
  };

  const beginStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const point = canvasPoint(e);
    if (!point) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    pushUndo();
    drawingRef.current = { lastX: point.x, lastY: point.y, pointerId: e.pointerId };
    stampAt(point.x, point.y);
    setRefineDirty(true);
  };

  const moveStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drawing = drawingRef.current;
    if (!drawing || e.pointerId !== drawing.pointerId) return;
    const point = canvasPoint(e);
    if (!point) return;
    e.preventDefault();
    stampAlong(drawing.lastX, drawing.lastY, point.x, point.y);
    drawing.lastX = point.x;
    drawing.lastY = point.y;
  };

  const endStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (drawingRef.current && e.pointerId === drawingRef.current.pointerId) {
      drawingRef.current = null;
    }
  };

  const undoStroke = () => {
    const canvas = editCanvasRef.current;
    const ctx = canvas?.getContext("2d", { willReadFrequently: true });
    const prev = undoRef.current.pop();
    if (!canvas || !ctx || !prev) return;
    try {
      redoRef.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
      ctx.putImageData(prev, 0, 0);
      setCanRedo(true);
      setCanUndo(undoRef.current.length > 0);
      setRefineDirty(true);
    } catch {
      // ignore
    }
  };

  const redoStroke = () => {
    const canvas = editCanvasRef.current;
    const ctx = canvas?.getContext("2d", { willReadFrequently: true });
    const next = redoRef.current.pop();
    if (!canvas || !ctx || !next) return;
    try {
      undoRef.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
      ctx.putImageData(next, 0, 0);
      setCanUndo(true);
      setCanRedo(redoRef.current.length > 0);
      setRefineDirty(true);
    } catch {
      // ignore
    }
  };

  const resetRefineCanvas = () => {
    const canvas = editCanvasRef.current;
    const pristine = pristineRef.current;
    const ctx = canvas?.getContext("2d", { willReadFrequently: true });
    if (!canvas || !ctx || !pristine) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(pristine, 0, 0);
    undoRef.current = [];
    redoRef.current = [];
    setCanUndo(false);
    setCanRedo(false);
    setRefineDirty(false);
  };

  const openRefine = useCallback(async () => {
    const sourceUrl = previewUrl || currentUrl;
    if (!sourceUrl) {
      setError("Nothing to refine yet — extract a preview or open the saved overlay first.");
      return;
    }
    setBusy("refine");
    setError(null);
    try {
      let objectUrl = previewUrl;
      if (!objectUrl && currentUrl) {
        const fetched = await fetch(currentUrl, { cache: "no-store" });
        if (!fetched.ok) throw new Error(`Could not load overlay: HTTP ${fetched.status}`);
        objectUrl = URL.createObjectURL(await fetched.blob());
        if (ownedBlobRef.current) URL.revokeObjectURL(ownedBlobRef.current);
        ownedBlobRef.current = objectUrl;
      }
      if (!objectUrl) throw new Error("Could not load overlay image");
      const img = await loadHtmlImage(objectUrl);
      const scale = Math.min(1, 1200 / Math.max(1, img.naturalWidth));
      const width = Math.max(1, Math.round(img.naturalWidth * scale));
      const height = Math.max(1, Math.round(img.naturalHeight * scale));
      const pristine = document.createElement("canvas");
      pristine.width = width;
      pristine.height = height;
      const pctx = pristine.getContext("2d", { willReadFrequently: true });
      if (!pctx) throw new Error("Canvas 2D is unavailable in this browser");
      pctx.drawImage(img, 0, 0, width, height);
      pristineRef.current = pristine;
      const canvas = editCanvasRef.current;
      // The canvas element mounts with this step — wait a frame for it.
      await new Promise((resolve) => window.setTimeout(resolve, 30));
      const live = editCanvasRef.current ?? canvas;
      const lctx = live?.getContext("2d", { willReadFrequently: true });
      if (!live || !lctx) throw new Error("Refine canvas is not ready — reopen this step");
      live.width = width;
      live.height = height;
      lctx.clearRect(0, 0, width, height);
      lctx.drawImage(pristine, 0, 0);
      // Fit the working pixels into a 620x260 stage box at zoom 1.
      const fit = Math.min(1, 620 / width, 260 / height);
      setRefineBase({
        w: Math.max(1, Math.round(width * fit)),
        h: Math.max(1, Math.round(height * fit)),
      });
      undoRef.current = [];
      redoRef.current = [];
      setCanUndo(false);
      setCanRedo(false);
      setRefineDirty(false);
      setZoom(1);
      setRefineReady(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open the refiner");
    } finally {
      setBusy(null);
    }
  }, [previewUrl, currentUrl]);

  // Entering the refine step lazily boots the canvas session.
  useEffect(() => {
    if (step === "refine" && !refineReady && busy !== "refine") {
      void openRefine();
    }
  }, [step, refineReady, busy, openRefine]);

  // Explicit display dims = base fit × zoom. Applied imperatively so no
  // stylesheet rule can stretch the canvas past its box. Self-healing:
  // if a hot-swapped session has pixels but no recorded base, derive the
  // fit from the live canvas instead of leaving intrinsic (huge) dims.
  useEffect(() => {
    const canvas = editCanvasRef.current;
    if (!canvas || !refineReady) return;
    let base = refineBase;
    if (!base && canvas.width > 0 && canvas.height > 0) {
      const fit = Math.min(1, 620 / canvas.width, 260 / canvas.height);
      base = {
        w: Math.max(1, Math.round(canvas.width * fit)),
        h: Math.max(1, Math.round(canvas.height * fit)),
      };
      setRefineBase(base);
    }
    if (!base) return;
    const w = Math.round(base.w * zoom);
    const h = Math.round(base.h * zoom);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    setRefineDims({ w, h });
  }, [zoom, refineReady, refineBase, step]);

  const handleSaveRefined = useCallback(async () => {
    const canvas = editCanvasRef.current;
    if (!canvas) return;
    setBusy("save");
    setError(null);
    try {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png")
      );
      if (!blob) throw new Error("Could not encode the refined overlay");
      const form = new FormData();
      form.append("image", blob, "refined-overlay.png");
      form.append("display_scale", String(displayScale));
      if (displayX != null) form.append("display_x", String(displayX));
      if (displayY != null) form.append("display_y", String(displayY));
      if (displayW != null) form.append("display_w", String(displayW));
      const res = await fetch(`/api/v3/assets/${assetId}/title-treatment/save-png`, {
        method: "POST",
        body: form,
      });
      if (!res.ok) throw new Error(`Save failed: HTTP ${res.status}`);
      const data = (await res.json()) as { url: string };
      setCurrentUrl(data.url);
      onSavedRef.current(data.url);
      setRefineDirty(false);
      void loadCurrent();
      setStep("place");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Save failed");
    } finally {
      setBusy(null);
    }
  }, [assetId, displayScale, displayX, displayY, displayW, loadCurrent]);

  // ---- shared bits ------------------------------------------------------

  const slider = (label: string, value: number, min: number, max: number, step: number, onChange: (v: number) => void, format: (v: number) => string) => (
    <label className="block">
      <span className="flex items-center justify-between font-mono text-[11px] text-text-secondary">
        <span>{label}</span>
        <span className="text-white">{format(value)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-1 w-full accent-white"
      />
    </label>
  );

  // Effective card-preview placement: explicit values win, otherwise the
  // PosterCard site defaults (centered 76% wide, 5% up).
  const effPlacement = (() => {
    const w = displayW ?? 76;
    return {
      x: displayX ?? (100 - w) / 2,
      y: displayY ?? 5,
      w,
    };
  })();

  // Drag-to-place on the card preview: pointer deltas convert to percent
  // of the preview box, clamped so the logo always stays fully on-card
  // (max left accounts for the current width — the fixed slider's flaw).
  const previewBoxRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number; pointerId: number } | null>(null);

  const beginOverlayDrag = (e: React.PointerEvent<HTMLImageElement>) => {
    const box = previewBoxRef.current;
    if (!box) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      baseX: effPlacement.x,
      baseY: effPlacement.y,
      pointerId: e.pointerId,
    };
  };

  const moveOverlayDrag = (e: React.PointerEvent<HTMLImageElement>) => {
    const drag = dragRef.current;
    const box = previewBoxRef.current;
    if (!drag || !box || e.pointerId !== drag.pointerId) return;
    e.preventDefault();
    const rect = box.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    setDisplayX(
      Math.min(100, Math.max(-25, drag.baseX + ((e.clientX - drag.startX) / rect.width) * 100))
    );
    setDisplayY(
      Math.min(100, Math.max(-25, drag.baseY - ((e.clientY - drag.startY) / rect.height) * 100))
    );
  };

  const endOverlayDrag = (e: React.PointerEvent<HTMLImageElement>) => {
    if (dragRef.current && e.pointerId === dragRef.current.pointerId) {
      dragRef.current = null;
    }
  };

  const steps: Array<{ id: Step; n: number; label: string; enabled: boolean }> = [
    { id: "source", n: 1, label: "Source", enabled: true },
    { id: "extract", n: 2, label: "Extract", enabled: token != null },
    { id: "refine", n: 3, label: "Refine", enabled: previewUrl != null || currentUrl != null },
    { id: "place", n: 4, label: "Place", enabled: true },
  ];
  const stepButton = (s: (typeof steps)[number]) => (
    <button
      key={s.id}
      type="button"
      disabled={!s.enabled || busy === "refine"}
      onClick={() => setStep(s.id)}
      aria-current={s.id === step ? "step" : undefined}
      className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
        s.id === step ? "bg-white text-black" : "border border-architectural-subtle text-text-secondary hover:text-white"
      }`}
    >
      <span className="font-mono tabular-nums">{s.n}</span>
      {s.label}
    </button>
  );

  return (
    <div className="rounded-xl border border-architectural-subtle bg-surface p-5 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-center gap-2 border-b border-architectural-subtle pb-3">
        <ScanText className="h-4 w-4 text-text-tertiary" />
        <h3 className="font-semibold text-sm text-white">Title Treatment Overlay</h3>
        <div className="ml-auto flex flex-wrap items-center gap-1.5" role="list" aria-label="Studio steps">
          {steps.map(stepButton)}
        </div>
      </div>
      <p className="text-[11px] leading-relaxed text-text-secondary">
        {step === "source" && "Start from the saved overlay or upload the vertical poster — the detector proposes the title band."}
        {step === "extract" && "Tune the cut box and keying dials; the preview refreshes live. Declutter dissolves background remnants the keyer keeps."}
        {step === "refine" && "Pixel tools for whatever the extractor kept: erase remnants, restore strokes you clipped, then save."}
        {step === "place" && "Size and place the overlay on the real card, then apply. Drag the logo directly."}
      </p>

      {error && (
        <p className="rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs text-red-300">{error}</p>
      )}

      {step === "source" && (
        <div className="space-y-4">
          {currentUrl ? (
            <div className="flex items-center gap-4 rounded-lg border border-architectural-subtle bg-obsidian/60 p-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={currentUrl}
                alt={`${assetTitle} current title treatment`}
                className="h-16 w-40 rounded-md border border-architectural-subtle bg-black object-contain"
              />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-white">Existing overlay detected</p>
                <p className="mt-1 truncate font-mono text-[11px] text-text-secondary">
                  {savedParams &&
                  [savedParams.x, savedParams.y, savedParams.w, savedParams.h].every((v) => typeof v === "number")
                    ? `box ${Math.round((savedParams.x as number) * 100)}%/${Math.round((savedParams.y as number) * 100)}% ${Math.round((savedParams.w as number) * 100)}×${Math.round((savedParams.h as number) * 100)} · ${savedParams.mode ?? "keyed"} · size ${Math.round(displayScale * 100)}%${placementSummary}`
                    : `saved overlay · size ${Math.round(displayScale * 100)}%${placementSummary}`}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-stretch gap-2 sm:flex-row sm:items-center">
                <button
                  type="button"
                  disabled={busy === "apply" || !placementDirty}
                  onClick={() => void handleApplyPlacement()}
                  title={placementDirty ? "Apply current placement" : "Matches the saved placement"}
                  className="flex items-center gap-1.5 rounded-lg border border-architectural-subtle px-3.5 py-2 text-xs font-semibold text-white transition hover:border-white/40 disabled:opacity-50"
                >
                  {busy === "apply" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : applyOk && !placementDirty ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : null}
                  {applyOk && !placementDirty ? "Applied" : "Apply placement"}
                </button>
                <button
                  type="button"
                  disabled={busy === "edit"}
                  onClick={() => void handleEditExisting()}
                  className="flex items-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-xs font-semibold text-black transition hover:bg-zinc-200 disabled:opacity-50"
                >
                  {busy === "edit" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Pencil className="h-3.5 w-3.5" />}
                  Edit values
                </button>
                <button
                  type="button"
                  onClick={() => void handleRemove()}
                  aria-label="Remove title treatment overlay"
                  className="flex h-10 w-10 items-center justify-center rounded-lg border border-architectural-subtle text-text-secondary transition hover:border-red-500/50 hover:text-red-400"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          ) : (
            <p className="rounded-lg border border-dashed border-architectural-subtle px-4 py-3 text-xs text-text-secondary">
              No overlay saved for this title yet — upload the vertical poster to cut one.
            </p>
          )}

          <div className="space-y-3">
            <input
              ref={verticalInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                setVerticalFile(f);
                setToken(null);
                setPreviewUrl(null);
              }}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => verticalInputRef.current?.click()}
              className="w-full rounded-lg border border-dashed border-architectural-subtle bg-obsidian/60 px-4 py-3 text-xs font-medium text-white transition hover:border-white/40"
            >
              {verticalFile ? verticalFile.name : "Choose vertical poster"}
            </button>
            {verticalPreview && (
              <div className="relative overflow-hidden rounded-lg border border-architectural-subtle">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={verticalPreview} alt="Vertical poster" className="max-h-80 w-full object-contain bg-black" />
                {imgSize && (
                  <div
                    className="pointer-events-none absolute border-2 border-[#E50914]"
                    style={{
                      left: `${box.x * 100}%`,
                      top: `${box.y * 100}%`,
                      width: `${box.w * 100}%`,
                      height: `${box.h * 100}%`,
                    }}
                  />
                )}
              </div>
            )}
            <button
              type="button"
              disabled={!verticalFile || busy === "detect"}
              onClick={() => void handleDetect()}
              className="relative flex w-full items-center justify-center gap-2 overflow-hidden rounded-lg bg-white px-4 py-2.5 text-xs font-semibold text-black transition hover:bg-zinc-200 disabled:opacity-50"
            >
              {busy === "detect" && detectProgress != null && (
                <span
                  aria-hidden="true"
                  className="absolute inset-0 origin-left bg-black/[0.14]"
                  style={
                    detectAnalyzing
                      ? undefined
                      : { transform: `scaleX(${Math.max(0.02, Math.min(1, detectProgress))})` }
                  }
                />
              )}
              {busy === "detect" && detectAnalyzing && (
                <span aria-hidden="true" className="sr-detect-shimmer absolute inset-y-0 w-1/3 bg-black/[0.14]" />
              )}
              <span className="relative z-10 flex items-center gap-2">
                {busy === "detect" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {busy === "detect"
                  ? detectAnalyzing
                    ? "Detecting title…"
                    : detectProgress != null
                      ? `Uploading ${Math.round(detectProgress * 100)}%`
                      : "Detect title band"
                  : token
                    ? "Detect again"
                    : "Detect title band"}
              </span>
            </button>
          </div>
        </div>
      )}

      {step === "extract" && (
        <div className="space-y-4">
          {!token ? (
            <p className="rounded-lg border border-dashed border-architectural-subtle px-4 py-3 text-xs text-text-secondary">
              No extraction workspace — detect a poster from the Source step first, or open the saved overlay with Edit values.
            </p>
          ) : (
            <div className="space-y-4">
            {/* The cut box, always visible: poster-backed when the upload is
                present, proportional outline otherwise. Sliders move this
                box live — no more guessing. */}
            <div className="overflow-hidden rounded-lg border border-architectural-subtle bg-black">
              <div
                className="relative mx-auto w-full max-w-sm"
                style={
                  imgSize && imgSize.w > 0 && imgSize.h > 0
                    ? { aspectRatio: `${imgSize.w} / ${imgSize.h}` }
                    : { aspectRatio: "3 / 4" }
                }
              >
                {verticalPreview ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={verticalPreview} alt="Source poster with cut box" className="absolute inset-0 h-full w-full object-contain" />
                ) : (
                  <div className="absolute inset-0 flex items-center justify-center px-6 text-center font-mono text-[10px] leading-relaxed text-text-tertiary">
                    Source poster not shown here — upload it in Source to see it under the box
                  </div>
                )}
                <div
                  className="pointer-events-none absolute border-2 border-[#E50914] bg-[#E50914]/10"
                  style={{
                    left: `${box.x * 100}%`,
                    top: `${box.y * 100}%`,
                    width: `${box.w * 100}%`,
                    height: `${box.h * 100}%`,
                  }}
                />
              </div>
              <p className="border-t border-architectural-subtle px-3 py-2 font-mono text-[10px] tabular-nums text-text-secondary">
                {`Cut box · left ${Math.round(box.x * 100)}% · top ${Math.round(box.y * 100)}% · ${Math.round(box.w * 100)}% × ${Math.round(box.h * 100)}%`}
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-3">
                <div className="flex min-h-40 items-center justify-center overflow-hidden rounded-lg border border-architectural-subtle bg-black p-3">
                  {previewUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={previewUrl} alt="Title treatment preview" className="max-h-48 object-contain" draggable={false} />
                  ) : (
                    <span className="px-4 text-center font-mono text-[11px] leading-relaxed text-text-tertiary">
                      Move the box sliders — the preview refreshes live
                    </span>
                  )}
                </div>
              </div>

              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  {slider("Left", box.x, 0, 0.9, 0.005, (v) => setBox((b) => ({ ...b, x: v })), (v) => `${Math.round(v * 100)}%`)}
                  {slider("Top", box.y, 0, 0.9, 0.005, (v) => setBox((b) => ({ ...b, y: v })), (v) => `${Math.round(v * 100)}%`)}
                  {slider("Width", box.w, 0.05, 1, 0.005, (v) => setBox((b) => ({ ...b, w: v })), (v) => `${Math.round(v * 100)}%`)}
                  {slider("Height", box.h, 0.02, 0.6, 0.005, (v) => setBox((b) => ({ ...b, h: v })), (v) => `${Math.round(v * 100)}%`)}
                </div>
                <div className="flex items-center gap-1.5">
                  {(["keyed", "flat"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={mode === m}
                      onClick={() => setMode(m)}
                      className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                        mode === m ? "bg-white text-black" : "border border-architectural-subtle text-text-secondary hover:text-white"
                      }`}
                    >
                      {m === "keyed" ? "Transparent" : "Flat crop"}
                    </button>
                  ))}
                  <span className="ml-auto font-mono text-[11px] text-text-tertiary">Feather</span>
                  <input
                    type="range"
                    min={0}
                    max={4}
                    step={1}
                    value={feather}
                    onChange={(e) => setFeather(Number(e.target.value))}
                    className="w-20 accent-white"
                    aria-label="Edge feather"
                  />
                </div>
                <div>
                  <label className="block">
                    <span className="flex items-center justify-between font-mono text-[11px] text-text-secondary">
                      <span>Cleanup</span>
                      <span className="text-white">{cleanup == null ? "Auto" : Math.round(cleanup)}</span>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={400}
                      step={5}
                      value={cleanup ?? 120}
                      onChange={(e) => setCleanup(Number(e.target.value))}
                      className="mt-1 w-full accent-white"
                      aria-label="Background cleanup strength"
                    />
                  </label>
                  <p className="mt-1 font-mono text-[10px] text-text-tertiary">Raise to dissolve background wash; letter cores survive longest</p>
                </div>
                <div>
                  {slider(
                    "Declutter",
                    declutter,
                    0,
                    3,
                    1,
                    setDeclutter,
                    (v) => DECLUTTER_LABELS[Math.round(v)] ?? `${Math.round(v)}`
                  )}
                  <p className="mt-1 font-mono text-[10px] text-text-tertiary">
                    Dissolves big background remnants the keyer keeps (wires, slabs, texture) — judged by letterform shape
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!previewUrl && !currentUrl}
                    onClick={() => setStep("refine")}
                    className="flex flex-1 items-center justify-center gap-2 rounded-lg border border-architectural-subtle px-4 py-2.5 text-xs font-semibold text-white transition hover:border-white/40 disabled:opacity-50"
                  >
                    Refine pixels →
                  </button>
                  <button
                    type="button"
                    disabled={!token || busy === "save"}
                    onClick={() => void handleSave()}
                    className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-white px-4 py-2.5 text-xs font-semibold text-black transition hover:bg-zinc-200 disabled:opacity-50"
                  >
                    {busy === "save" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Save overlay
                  </button>
                </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {step === "refine" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {([
              { id: "erase" as RefineTool, label: "Eraser", Icon: Eraser },
              { id: "restore" as RefineTool, label: "Restore", Icon: Brush },
            ]).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                aria-pressed={refineTool === id}
                onClick={() => setRefineTool(id)}
                className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${
                  refineTool === id ? "bg-white text-black" : "border border-architectural-subtle text-text-secondary hover:text-white"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
            <span className="mx-1 hidden h-5 w-px bg-white/10 sm:block" aria-hidden="true" />
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={undoStroke}
                disabled={!canUndo}
                aria-label="Undo brush stroke"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-architectural-subtle text-text-secondary transition hover:text-white disabled:opacity-40"
              >
                <Undo2 className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={redoStroke}
                disabled={!canRedo}
                aria-label="Redo brush stroke"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-architectural-subtle text-text-secondary transition hover:text-white disabled:opacity-40"
              >
                <Redo2 className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(4, z * 2))}
                disabled={zoom >= 4}
                aria-label="Zoom in"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-architectural-subtle text-text-secondary transition hover:text-white disabled:opacity-40"
              >
                <ZoomIn className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoom(1)}
                disabled={zoom <= 1}
                aria-label="Reset zoom"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-architectural-subtle text-text-secondary transition hover:text-white disabled:opacity-40"
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setRefineBg((b) => (b === "poster" ? "checker" : "poster"))}
                aria-pressed={refineBg === "checker"}
                title={refineBg === "poster" ? "Show transparency grid" : "Show poster behind"}
                aria-label={refineBg === "poster" ? "Show transparency grid" : "Show poster behind"}
                className={`flex h-8 w-8 items-center justify-center rounded-lg border transition hover:text-white ${
                  refineBg === "checker" ? "border-white/40 text-white" : "border-architectural-subtle text-text-secondary"
                }`}
              >
                <Layers className="h-4 w-4" />
              </button>
            </div>
            <div className="ml-auto flex min-w-[160px] flex-1 items-center gap-2 sm:max-w-[240px]">
              <span className="font-mono text-[11px] text-text-secondary">Brush</span>
              <input
                type="range"
                min={6}
                max={140}
                step={2}
                value={brushSize}
                onChange={(e) => setBrushSize(Number(e.target.value))}
                className="w-full accent-white"
                aria-label="Brush size"
              />
              <span className="w-10 text-right font-mono text-[11px] tabular-nums text-white">{brushSize}px</span>
            </div>
          </div>

          {/* The stage shrink-wraps the canvas: backdrop layers share the
              canvas box exactly, so nothing renders at container size and
              the overlay can never look blown up. */}
          <div className="max-h-[52vh] min-h-60 overflow-auto rounded-lg border border-architectural-subtle bg-black p-4">
            <div className="relative mx-auto w-fit max-w-full">
              {refineBg === "poster" && posterUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={posterUrl}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  className="pointer-events-none absolute inset-0 h-full w-full object-contain opacity-60"
                />
              ) : (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0"
                  style={{
                    backgroundImage:
                      "linear-gradient(45deg, #1a1c22 25%, transparent 25%), linear-gradient(-45deg, #1a1c22 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #1a1c22 75%), linear-gradient(-45deg, transparent 75%, #1a1c22 75%)",
                    backgroundSize: "20px 20px",
                    backgroundPosition: "0 0, 0 10px, 10px -10px, -10px 0",
                  }}
                />
              )}
            {busy === "refine" && !refineReady ? (
              <div className="relative z-10 flex min-h-60 items-center justify-center gap-2 p-10 font-mono text-[11px] text-text-tertiary">
                <Loader2 className="h-4 w-4 animate-spin" />
                Preparing canvas…
              </div>
            ) : (
              <canvas
                ref={editCanvasRef}
                onPointerDown={beginStroke}
                onPointerMove={moveStroke}
                onPointerUp={endStroke}
                onPointerCancel={endStroke}
                className="relative z-10 block cursor-crosshair touch-none"
                aria-label="Overlay pixel editor. Erase background remnants or restore clipped strokes."
              />
            )}
            </div>
          </div>
          <p className="font-mono text-[10px] leading-relaxed text-text-tertiary">
            {refineTool === "erase"
              ? "Paint over background remnants to dissolve them. Poster shows through so misses are obvious."
              : "Paint over clipped letter edges to bring the original extraction back."}{" "}
            {zoom !== 1 && `Zoom ${zoom}× · drag to pan. `}
            {refineDims ? `Canvas ${refineDims.w}×${refineDims.h}px. ` : ""}
            {refineDirty ? "Unsaved brushwork." : "Pristine."}
          </p>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={resetRefineCanvas}
              disabled={!refineReady}
              className="rounded-lg border border-architectural-subtle px-4 py-2.5 text-xs font-medium text-text-secondary transition hover:text-white disabled:opacity-50"
            >
              Reset canvas
            </button>
            <button
              type="button"
              disabled={!refineReady || !refineDirty || busy === "save"}
              onClick={() => void handleSaveRefined()}
              className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-white px-4 py-2.5 text-xs font-semibold text-black transition hover:bg-zinc-200 disabled:opacity-50"
            >
              {busy === "save" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save refined overlay
            </button>
          </div>
        </div>
      )}

      {step === "place" && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            {slider("Overlay size", displayScale, 0.4, 1, 0.01, setDisplayScale, (v) => `${Math.round(v * 100)}%`)}
            {slider("Overlay width", effPlacement.w, 10, 100, 0.5, (v) => setDisplayW(v), (v) => `${Math.round(v)}%`)}
          </div>
          <div className="mt-1 flex items-center justify-between">
            <p className="font-mono text-[10px] text-text-tertiary">
              Drag the logo on the card preview to place it ·{" "}
              {`left ${Math.round(effPlacement.x)}% · bottom ${Math.round(effPlacement.y)}%`}
            </p>
            {(displayX != null || displayY != null || displayW != null) && (
              <button
                type="button"
                onClick={() => {
                  setDisplayX(null);
                  setDisplayY(null);
                  setDisplayW(null);
                }}
                className="font-mono text-[10px] text-text-secondary underline-offset-2 hover:text-white hover:underline"
              >
                Reset position
              </button>
            )}
          </div>

          {(currentUrl || posterUrl) && (
            <div>
              <p className="font-mono text-[11px] text-text-secondary">Card preview · drag the logo to place it</p>
              <div ref={previewBoxRef} className="relative mx-auto mt-2 aspect-video w-full max-w-md touch-none overflow-hidden rounded-xl bg-black">
                {posterUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={posterUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
                )}
                {(previewUrl || currentUrl) && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={previewUrl || currentUrl || ""}
                    alt={`${assetTitle} title treatment`}
                    draggable={false}
                    onPointerDown={beginOverlayDrag}
                    onPointerMove={moveOverlayDrag}
                    onPointerUp={endOverlayDrag}
                    onPointerCancel={endOverlayDrag}
                    className="absolute z-10 origin-bottom cursor-move touch-none drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]"
                    style={{
                      left: `${effPlacement.x}%`,
                      bottom: `${effPlacement.y}%`,
                      width: `${effPlacement.w}%`,
                      transform: displayScale !== 1 ? `scale(${displayScale})` : undefined,
                      transformOrigin: "bottom center",
                    }}
                  />
                )}
              </div>
            </div>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy === "apply" || !placementDirty}
              onClick={() => void handleApplyPlacement()}
              title={placementDirty ? "Apply current placement" : "Matches the saved placement"}
              className="flex flex-1 items-center justify-center gap-2 rounded-lg border border-architectural-subtle px-4 py-2.5 text-xs font-semibold text-white transition hover:border-white/40 disabled:opacity-50"
            >
              {busy === "apply" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : applyOk && !placementDirty ? (
                <Check className="h-3.5 w-3.5" />
              ) : null}
              {applyOk && !placementDirty ? "Applied" : "Apply placement"}
            </button>
            {currentUrl && (
              <button
                type="button"
                onClick={() => void handleRemove()}
                aria-label="Remove title treatment overlay"
                className="flex h-10 w-10 items-center justify-center rounded-lg border border-architectural-subtle text-text-secondary transition hover:border-red-500/50 hover:text-red-400"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
