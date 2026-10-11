"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Brush,
  Check,
  Eraser,
  Layers,
  Loader2,
  Magnet,
  Moon,
  Move,
  Pencil,
  Pipette,
  Redo2,
  RefreshCw,
  ScanText,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  Undo2,
  Upload,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Slider } from "@/components/primitives/Slider";
import { ConfirmationModal } from "@/components/admin/ConfirmationModal";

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
type Tab = "upload" | "extract" | "place" | "refine";
type RefineTool = "erase" | "restore";
type ExtractionMode = "ai" | "color_match" | "keyed" | "flat";

interface SavedTreatmentParams {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  mode?: string;
  feather?: number;
  threshold?: number | null;
  match_color?: string | null;
  tolerance?: number | null;
  declutter?: number;
  display?: { scale?: number; x?: number | null; y?: number | null; w?: number | null; rot?: number | null };
}

const DECLUTTER_LABELS = [
  "Off (Raw)",
  "Light (Despeckle)",
  "Smart (Isolate Title)",
  "Strict (Title Only)",
];

const CHECKERBOARD_DARK: React.CSSProperties = {
  backgroundImage: `
    linear-gradient(45deg, #222222 25%, transparent 25%),
    linear-gradient(-45deg, #222222 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, #222222 75%),
    linear-gradient(-45deg, transparent 75%, #222222 75%)
  `,
  backgroundSize: "14px 14px",
  backgroundPosition: "0 0, 0 7px, 7px -7px, -7px 0",
  backgroundColor: "#111111",
};

const CHECKERBOARD_LIGHT: React.CSSProperties = {
  backgroundImage: `
    linear-gradient(45deg, #d4d4d8 25%, transparent 25%),
    linear-gradient(-45deg, #d4d4d8 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, #d4d4d8 75%),
    linear-gradient(-45deg, transparent 75%, #d4d4d8 75%)
  `,
  backgroundSize: "14px 14px",
  backgroundPosition: "0 0, 0 7px, 7px -7px, -7px 0",
  backgroundColor: "#f4f4f5",
};

const CHECKERBOARD_STYLE: React.CSSProperties = CHECKERBOARD_DARK;

// Placement coordinate from saved meta: number in range, else site default.
function asDisplayCoord(raw: unknown, min: number, max: number): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  return Math.min(max, Math.max(min, raw));
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith("blob:") && !src.startsWith("data:")) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not load overlay image"));
    img.src = src;
  });
}

/**
 * Title Art Studio (Admin Metadata tab)
 *
 * Re-architected with a streamlined, uncluttered workspace:
 *   - Overview card showing active title treatment state & quick actions
 *   - Direct Upload tab: drag & drop pre-cleaned transparent PNG / WebP logos
 *   - Poster Extractor tab: automated detection, cut box & declutter dials
 *   - Card Placement tab: live aspect-video card preview, drag & magnetic snapping
 *   - Pixel Editor tab: eraser & restore brushes for fine pixel refinement
 *   - Collapsible Source Poster Settings: cleanly isolated for background updates
 */
export function TitleTreatmentStudio({
  assetId,
  assetTitle,
  posterUrl,
  onSaved,
}: TitleTreatmentStudioProps) {
  // Navigation & mode
  const [tab, setTab] = useState<Tab>("upload");
  const initialTabSetRef = useRef(false);
  const [canvasTheme, setCanvasTheme] = useState<"dark" | "light">(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = localStorage.getItem("hafflix_treatment_canvas_theme");
        if (saved === "light" || saved === "dark") return saved;
      } catch {}
    }
    return "dark";
  });
  const checkerStyle = canvasTheme === "light" ? CHECKERBOARD_LIGHT : CHECKERBOARD_DARK;

  useEffect(() => {
    try {
      localStorage.setItem("hafflix_treatment_canvas_theme", canvasTheme);
    } catch {}
  }, [canvasTheme]);

  // Direct upload state & Background Removal
  const [directFile, setDirectFile] = useState<File | null>(null);
  const [directPreview, setDirectPreview] = useState<string | null>(null);
  const [directImgDims, setDirectImgDims] = useState<{ w: number; h: number } | null>(null);
  const [directDragging, setDirectDragging] = useState(false);
  const directInputRef = useRef<HTMLInputElement | null>(null);

  const [directRemoveBg, setDirectRemoveBg] = useState(false);
  const [directToken, setDirectToken] = useState<string | null>(null);
  const [directKeyedUrl, setDirectKeyedUrl] = useState<string | null>(null);
  const [directMode, setDirectMode] = useState<ExtractionMode>("ai");
  const [directCleanup, setDirectCleanup] = useState<number | null>(null);
  const [directFeather, setDirectFeather] = useState(1);
  const [directDeclutter, setDirectDeclutter] = useState(0);
  const [directMatchColor, setDirectMatchColor] = useState<string>("");
  const [directTolerance, setDirectTolerance] = useState<number>(18);
  const [directKeying, setDirectKeying] = useState(false);
  const directPreviewTimer = useRef<number | null>(null);

  // Extractor state
  const [verticalFile, setVerticalFile] = useState<File | null>(null);
  const [verticalPreview, setVerticalPreview] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);
  const [box, setBox] = useState<Box>({ x: 0.1, y: 0.7, w: 0.8, h: 0.2 });
  const [mode, setMode] = useState<ExtractionMode>("ai");
  const [matchColor, setMatchColor] = useState<string>("");
  const [tolerance, setTolerance] = useState<number>(18);
  const [feather, setFeather] = useState(1);
  const [cleanup, setCleanup] = useState<number | null>(null);
  const [declutter, setDeclutter] = useState(0);
  const [detectProgress, setDetectProgress] = useState<number | null>(null);
  const [detectAnalyzing, setDetectAnalyzing] = useState(false);
  const verticalInputRef = useRef<HTMLInputElement | null>(null);

  // Card Placement state
  const [displayScale, setDisplayScale] = useState(1);
  const [displayX, setDisplayX] = useState<number | null>(null);
  const [displayY, setDisplayY] = useState<number | null>(null);
  const [displayW, setDisplayW] = useState<number | null>(null);
  const [displayRot, setDisplayRot] = useState<number | null>(null);
  const [snapping, setSnapping] = useState(true);
  const [activeSnapGuides, setActiveSnapGuides] = useState<{
    xPercent?: number | null;
    yPercent?: number | null;
    label?: string | null;
  }>({});
  const previewBoxRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    baseX: number;
    baseY: number;
    pointerId: number;
  } | null>(null);
  const overlayImgRef = useRef<HTMLImageElement | null>(null);
  const [applyOk, setApplyOk] = useState(false);

  // Core saved state & preview
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [currentUrl, setCurrentUrl] = useState<string | null>(null);
  const [savedParams, setSavedParams] = useState<SavedTreatmentParams | null>(null);
  const [busy, setBusy] = useState<
    "detect" | "preview" | "save" | "edit" | "apply" | "refine" | "source" | "remove" | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showReplaceConfirm, setShowReplaceConfirm] = useState(false);
  const previewTimer = useRef<number | null>(null);

  // Source poster management
  const [storedSourceUrl, setStoredSourceUrl] = useState<string | null>(null);
  const [replaceAsPoster, setReplaceAsPoster] = useState(false);
  const sourceInputRef = useRef<HTMLInputElement | null>(null);

  // Refine-canvas session
  const [refineTool, setRefineTool] = useState<RefineTool>("erase");
  const [brushSize, setBrushSize] = useState(36);
  const [zoom, setZoom] = useState(1);
  const [refineBg, setRefineBg] = useState<"poster" | "checker">("poster");
  const [refineBgUrl, setRefineBgUrl] = useState<string | null>(null);
  const [refineReady, setRefineReady] = useState(false);
  const [refineDirty, setRefineDirty] = useState(false);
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
  const lastRefinedUrlRef = useRef<string | null>(null);
  const [cursorPos, setCursorPos] = useState<{
    x: number;
    y: number;
    diameter: number;
    visible: boolean;
  }>({
    x: 0,
    y: 0,
    diameter: 36,
    visible: false,
  });

  const onSavedRef = useRef(onSaved);
  useEffect(() => {
    onSavedRef.current = onSaved;
  });

  // Load current saved title treatment
  const loadCurrent = useCallback(async () => {
    try {
      const res = await fetch(`/api/v3/assets/${assetId}/title-treatment`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        url: string | null;
        params?: SavedTreatmentParams | null;
        source_url?: string | null;
      };
      setCurrentUrl(data.url);
      setSavedParams(data.params ?? null);
      if (data.source_url) {
        setStoredSourceUrl(data.source_url);
      }
      const scale = data.params?.display?.scale;
      if (typeof scale === "number" && Number.isFinite(scale)) {
        setDisplayScale(Math.min(1, Math.max(0.4, scale)));
      }
      setDisplayX(asDisplayCoord(data.params?.display?.x, -25, 100));
      setDisplayY(asDisplayCoord(data.params?.display?.y, -25, 100));
      setDisplayW(asDisplayCoord(data.params?.display?.w, 10, 100));
      const rot = data.params?.display?.rot;
      if (typeof rot === "number" && Number.isFinite(rot)) {
        setDisplayRot(Math.min(180, Math.max(-180, rot)));
      } else {
        setDisplayRot(null);
      }
      if (typeof data.params?.x === "number" && typeof data.params?.y === "number") {
        setBox({
          x: Number(data.params.x),
          y: Number(data.params.y),
          w: Number(data.params.w ?? 0.8),
          h: Number(data.params.h ?? 0.2),
        });
      }
      onSavedRef.current(data.url);

      if (!initialTabSetRef.current && data.url) {
        initialTabSetRef.current = true;
        setTab("place");
      }
    } catch {
      // ignore
    }
  }, [assetId]);

  // Reset state on assetId change
  useEffect(() => {
    initialTabSetRef.current = false;
    setTab("upload");
    setDirectFile(null);
    setDirectPreview(null);
    setDirectImgDims(null);
    setDirectRemoveBg(false);
    if (directKeyedUrl) URL.revokeObjectURL(directKeyedUrl);
    setDirectKeyedUrl(null);
    setDirectToken(null);
    setDirectMode("ai");
    setDirectCleanup(null);
    setDirectFeather(1);
    setDirectDeclutter(0);
    setDirectMatchColor("");
    setDirectTolerance(18);
    setDirectKeying(false);
    setVerticalFile(null);
    setVerticalPreview(null);
    setStoredSourceUrl(null);
    setToken(null);
    setMode("ai");
    setMatchColor("");
    setTolerance(18);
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
    setShowDeleteConfirm(false);
    setShowReplaceConfirm(false);
    setReplaceAsPoster(false);
    setRefineReady(false);
    setRefineDirty(false);
    setRefineBase(null);
    setRefineDims(null);
    setRefineBgUrl(null);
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
      if (directPreviewTimer.current) window.clearTimeout(directPreviewTimer.current);
    };
  }, [assetId, loadCurrent]);

  // Direct upload preview
  useEffect(() => {
    if (!directFile) {
      setDirectPreview(null);
      setDirectImgDims(null);
      return;
    }
    const url = URL.createObjectURL(directFile);
    setDirectPreview(url);
    const img = new Image();
    img.onload = () => {
      setDirectImgDims({ w: img.naturalWidth, h: img.naturalHeight });
    };
    img.src = url;
    return () => URL.revokeObjectURL(url);
  }, [directFile]);

  // Vertical poster preview
  useEffect(() => {
    if (!verticalFile) {
      setVerticalPreview(null);
      return;
    }
    const url = URL.createObjectURL(verticalFile);
    setVerticalPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [verticalFile]);

  // ---- Direct upload & Background Removal actions ------------------------
  const runDirectDetect = useCallback(
    async (file: File): Promise<string | null> => {
      setDirectKeying(true);
      try {
        const form = new FormData();
        form.append("image", file);
        const res = await fetch(`/api/v3/assets/${assetId}/title-treatment/detect`, {
          method: "POST",
          body: form,
        });
        if (!res.ok) throw new Error(`Detection failed: HTTP ${res.status}`);
        const data = (await res.json()) as { token: string; width: number; height: number };
        setDirectToken(data.token);
        return data.token;
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Background detection failed");
        return null;
      } finally {
        setDirectKeying(false);
      }
    },
    [assetId]
  );

  const refreshDirectKeyedPreview = useCallback(
    async (tokenToUse?: string | null) => {
      const activeToken = tokenToUse ?? directToken;
      if (!activeToken) return;
      setDirectKeying(true);
      try {
        const res = await fetch(`/api/v3/assets/${assetId}/title-treatment/preview`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: activeToken,
            x: 0,
            y: 0,
            w: 1,
            h: 1,
            mode: directMode,
            feather: directFeather,
            threshold: directCleanup,
            declutter: directDeclutter,
            match_color: directMatchColor.trim() ? directMatchColor.trim() : null,
            tolerance: directTolerance,
          }),
        });
        if (!res.ok) throw new Error(`Keying preview failed: HTTP ${res.status}`);
        const blob = await res.blob();
        setDirectKeyedUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return URL.createObjectURL(blob);
        });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Keying preview failed");
      } finally {
        setDirectKeying(false);
      }
    },
    [
      assetId,
      directToken,
      directMode,
      directFeather,
      directCleanup,
      directDeclutter,
      directMatchColor,
      directTolerance,
    ]
  );

  // Trigger background removal detection & preview when enabled
  useEffect(() => {
    if (!directFile || !directRemoveBg) return;
    let cancelled = false;

    const trigger = async () => {
      let currentTok = directToken;
      if (!currentTok) {
        currentTok = await runDirectDetect(directFile);
        if (cancelled || !currentTok) return;
      }
      if (directPreviewTimer.current) window.clearTimeout(directPreviewTimer.current);
      directPreviewTimer.current = window.setTimeout(() => {
        if (!cancelled && currentTok) {
          void refreshDirectKeyedPreview(currentTok);
        }
      }, 250);
    };

    void trigger();

    return () => {
      cancelled = true;
      if (directPreviewTimer.current) window.clearTimeout(directPreviewTimer.current);
    };
  }, [
    directFile,
    directRemoveBg,
    directMode,
    directFeather,
    directCleanup,
    directDeclutter,
    directMatchColor,
    directTolerance,
    directToken,
    runDirectDetect,
    refreshDirectKeyedPreview,
  ]);

  const handleDirectSave = useCallback(async () => {
    if (!directFile) return;
    setBusy("save");
    setError(null);
    try {
      const form = new FormData();
      if (directRemoveBg && directKeyedUrl) {
        const fetched = await fetch(directKeyedUrl);
        const blob = await fetched.blob();
        form.append("image", blob, directFile.name.replace(/\.[^.]+$/, ".png"));
        if (directToken) form.append("token", directToken);
        if (typeof directCleanup === "number") form.append("threshold", String(directCleanup));
        if (typeof directDeclutter === "number") form.append("declutter", String(directDeclutter));
        if (typeof directFeather === "number") form.append("feather", String(directFeather));
        if (directMatchColor.trim()) form.append("match_color", directMatchColor.trim());
        if (typeof directTolerance === "number") form.append("tolerance", String(directTolerance));
        form.append("x", "0");
        form.append("y", "0");
        form.append("w", "1");
        form.append("h", "1");
        form.append("mode", directMode);
      } else {
        form.append("image", directFile);
        form.append("mode", "direct");
      }
      form.append("display_scale", String(displayScale));
      if (displayX != null) form.append("display_x", String(displayX));
      if (displayY != null) form.append("display_y", String(displayY));
      if (displayW != null) form.append("display_w", String(displayW));
      if (displayRot != null) form.append("display_rot", String(displayRot));

      const res = await fetch(`/api/v3/assets/${assetId}/title-treatment/save-png`, {
        method: "POST",
        body: form,
      });
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          const body = (await res.json()) as { detail?: unknown };
          if (typeof body.detail === "string") detail = body.detail;
        } catch {
          // ignore
        }
        throw new Error(`Upload failed: ${detail}`);
      }
      const data = (await res.json()) as { url: string };
      setCurrentUrl(data.url);
      onSavedRef.current(data.url);
      setDirectFile(null);
      setDirectKeyedUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      setDirectToken(null);
      void loadCurrent();
      setTab("place");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Upload failed");
    } finally {
      setBusy(null);
      setShowReplaceConfirm(false);
    }
  }, [
    directFile,
    directRemoveBg,
    directKeyedUrl,
    directToken,
    directCleanup,
    directDeclutter,
    directFeather,
    directMatchColor,
    directTolerance,
    directMode,
    displayScale,
    displayX,
    displayY,
    displayW,
    displayRot,
    assetId,
    loadCurrent,
  ]);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDirectDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|avif|bmp|tiff|gif)$/i.test(file.name)) {
        setDirectFile(file);
        setError(null);
        const isNonTransparent = !file.type.includes("png") && !file.type.includes("webp");
        setDirectRemoveBg(isNonTransparent);
        setDirectToken(null);
        if (directKeyedUrl) {
          URL.revokeObjectURL(directKeyedUrl);
          setDirectKeyedUrl(null);
        }
      } else {
        setError("Please choose a valid image file (PNG, JPEG, WebP, AVIF, BMP, etc.).");
      }
    }
  };

  const handleDirectFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    if (file) {
      setDirectFile(file);
      setError(null);
      const isNonTransparent = !file.type.includes("png") && !file.type.includes("webp");
      setDirectRemoveBg(isNonTransparent);
      setDirectToken(null);
      if (directKeyedUrl) {
        URL.revokeObjectURL(directKeyedUrl);
        setDirectKeyedUrl(null);
      }
    }
  };

  const handleTransferToExtractor = () => {
    if (!directFile) return;
    setVerticalFile(directFile);
    setToken(null);
    setPreviewUrl(null);
    setTab("extract");
  };

  // ---- Extractor detection & preview -------------------------------------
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
        const sorted = [...data.bands].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
        const best = (sorted[0]?.score ?? 0) > 0 ? sorted[0] : data.bands[0];
        setBox({ x: best.x, y: best.y, w: best.w, h: best.h });
      }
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
        body: JSON.stringify({
          token,
          ...box,
          mode,
          feather,
          threshold: cleanup,
          declutter,
          match_color: matchColor.trim() ? matchColor.trim() : null,
          tolerance,
        }),
      });
      if (!res.ok) throw new Error(`Preview failed: HTTP ${res.status}`);
      const blob = await res.blob();
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return URL.createObjectURL(blob);
      });
      setRefineReady(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Preview failed");
    } finally {
      setBusy(null);
    }
  }, [token, assetId, box, mode, feather, cleanup, declutter, matchColor, tolerance]);

  // Debounced preview when extractor parameters change
  useEffect(() => {
    if (!token) return;
    if (previewTimer.current) window.clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(() => void refreshPreview(), 450);
    return () => {
      if (previewTimer.current) window.clearTimeout(previewTimer.current);
    };
  }, [token, box, mode, feather, cleanup, declutter, matchColor, tolerance, refreshPreview]);

  const handleSaveExtractor = useCallback(async () => {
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
          match_color: matchColor.trim() ? matchColor.trim() : null,
          tolerance,
          display_scale: displayScale,
          display_x: displayX,
          display_y: displayY,
          display_w: displayW,
          display_rot: displayRot,
        }),
      });
      if (!res.ok) throw new Error(`Save failed: HTTP ${res.status}`);
      const data = (await res.json()) as { url: string };
      setCurrentUrl(data.url);
      onSavedRef.current(data.url);
      void loadCurrent();
      setTab("place");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Save failed");
    } finally {
      setBusy(null);
    }
  }, [
    token,
    assetId,
    box,
    mode,
    feather,
    cleanup,
    declutter,
    matchColor,
    tolerance,
    displayScale,
    displayX,
    displayY,
    displayW,
    displayRot,
    loadCurrent,
  ]);

  const handleEditExisting = useCallback(async () => {
    setBusy("edit");
    setError(null);
    try {
      const res = await fetch(`/api/v3/assets/${assetId}/title-treatment/edit-token`, {
        method: "POST",
      });
      if (res.status === 404) {
        throw new Error(
          "No editable source stored for this title — upload the vertical poster below to extract."
        );
      }
      if (!res.ok) throw new Error(`Edit failed: HTTP ${res.status}`);
      const data = (await res.json()) as {
        token: string;
        width: number;
        height: number;
        bands: TitleBand[];
        source_url?: string | null;
        params?: SavedTreatmentParams | null;
      };
      setToken(data.token);
      setImgSize({ w: data.width, h: data.height });
      if (data.source_url) {
        setStoredSourceUrl(data.source_url);
      }
      if (data.params) {
        setSavedParams(data.params);
      }
      const saved = data.params ?? savedParams;
      if (
        saved &&
        [saved.x, saved.y, saved.w, saved.h].every((v) => typeof v === "number") &&
        (saved.x as number) >= 0 &&
        (saved.y as number) >= 0 &&
        (saved.w as number) > 0 &&
        (saved.h as number) > 0
      ) {
        const sx = Math.max(0, Math.min(0.95, saved.x as number));
        const sy = Math.max(0, Math.min(0.95, saved.y as number));
        const sw = Math.max(0.05, Math.min(1 - sx, saved.w as number));
        const sh = Math.max(0.02, Math.min(1 - sy, saved.h as number));
        setBox({ x: sx, y: sy, w: sw, h: sh });
      } else if (data.bands.length > 0) {
        const sorted = [...data.bands].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
        const best = (sorted[0]?.score ?? 0) > 0 ? sorted[0] : data.bands[0];
        setBox({ x: best.x, y: best.y, w: best.w, h: best.h });
      } else {
        setBox({ x: 0.1, y: 0.65, w: 0.8, h: 0.22 });
      }
      if (
        saved?.mode === "keyed" ||
        saved?.mode === "flat" ||
        saved?.mode === "ai" ||
        saved?.mode === "color_match"
      ) {
        setMode(saved.mode);
      }
      if (typeof saved?.tolerance === "number" && Number.isFinite(saved.tolerance)) {
        setTolerance(Math.min(60, Math.max(5, Math.round(saved.tolerance))));
      } else {
        setTolerance(18);
      }
      if (typeof saved?.match_color === "string") {
        setMatchColor(saved.match_color);
      } else {
        setMatchColor("");
      }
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
      const rot = saved?.display?.rot;
      setDisplayRot(typeof rot === "number" && Number.isFinite(rot) ? Math.min(180, Math.max(-180, rot)) : null);
      setTab("extract");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Edit failed");
    } finally {
      setBusy(null);
    }
  }, [assetId, savedParams]);

  // ---- Card placement & drag handlers ------------------------------------
  const handleApplyPlacement = useCallback(async () => {
    setBusy("apply");
    setError(null);
    setApplyOk(false);
    try {
      const res = await fetch(`/api/v3/assets/${assetId}/title-treatment/display`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scale: displayScale, x: displayX, y: displayY, w: displayW, rot: displayRot }),
      });
      if (!res.ok) throw new Error(`Apply failed: HTTP ${res.status}`);
      const data = (await res.json()) as {
        url: string | null;
        params?: SavedTreatmentParams | null;
      };
      setSavedParams(data.params ?? null);
      setApplyOk(true);
      onSavedRef.current(data.url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Apply failed");
    } finally {
      setBusy(null);
    }
  }, [assetId, displayScale, displayX, displayY, displayW, displayRot]);

  const placementSummary = (() => {
    const parts: string[] = [];
    if (displayX != null) parts.push(`left ${Math.round(displayX)}%`);
    if (displayY != null) parts.push(`bottom ${Math.round(displayY)}%`);
    if (displayW != null) parts.push(`width ${Math.round(displayW)}%`);
    if (displayRot != null) parts.push(`rot ${Math.round(displayRot)}°`);
    return parts.length > 0 ? ` · ${parts.join(" ")}` : "";
  })();

  const savedScale = (() => {
    const raw = savedParams?.display?.scale;
    return typeof raw === "number" && Number.isFinite(raw)
      ? Math.min(1, Math.max(0.4, raw))
      : 1;
  })();

  const savedCoord = (raw: unknown, fallback: number | null) =>
    asDisplayCoord(raw, -25, 100) ?? fallback;

  const savedRot = (() => {
    const raw = savedParams?.display?.rot;
    return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
  })();

  const placementDirty =
    Math.abs(displayScale - savedScale) > 0.005 ||
    (displayX ?? savedCoord(savedParams?.display?.x, null)) !==
      savedCoord(savedParams?.display?.x, null) ||
    (displayY ?? savedCoord(savedParams?.display?.y, null)) !==
      savedCoord(savedParams?.display?.y, null) ||
    (displayW ?? savedCoord(savedParams?.display?.w, null)) !==
      savedCoord(savedParams?.display?.w, null) ||
    (displayRot ?? null) !== savedRot;

  useEffect(() => {
    if (placementDirty) setApplyOk(false);
  }, [placementDirty]);

  const effPlacement = (() => {
    const w = displayW ?? 76;
    return {
      x: displayX ?? (100 - w) / 2,
      y: displayY ?? 5,
      w,
    };
  })();

  const beginOverlayDrag = (e: React.PointerEvent<HTMLImageElement>) => {
    const boxEl = previewBoxRef.current;
    if (!boxEl) return;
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
    const boxEl = previewBoxRef.current;
    if (!drag || !boxEl || e.pointerId !== drag.pointerId) return;
    e.preventDefault();
    const rect = boxEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    let targetX = drag.baseX + ((e.clientX - drag.startX) / rect.width) * 100;
    let targetY = drag.baseY - ((e.clientY - drag.startY) / rect.height) * 100;

    let snappedGuideX: number | null = null;
    let snappedGuideY: number | null = null;
    let snapLabel: string | null = null;

    if (snapping && !e.altKey) {
      const SNAP_TOLERANCE_X = 2.0;
      const SNAP_TOLERANCE_Y = 2.0;

      const xTargets = [
        { val: (100 - effPlacement.w) / 2, guide: 50, label: "Center (50%)" },
        { val: 4, guide: 4, label: "Left 4%" },
        { val: 6, guide: 6, label: "Left 6%" },
        { val: 8, guide: 8, label: "Left 8%" },
        { val: 12, guide: 12, label: "Left 12%" },
        { val: 100 - effPlacement.w - 4, guide: 96, label: "Right 4%" },
        { val: 100 - effPlacement.w - 6, guide: 94, label: "Right 6%" },
        { val: 100 - effPlacement.w - 8, guide: 92, label: "Right 8%" },
        { val: 100 - effPlacement.w - 12, guide: 88, label: "Right 12%" },
      ];

      for (const t of xTargets) {
        if (Math.abs(targetX - t.val) <= SNAP_TOLERANCE_X) {
          targetX = t.val;
          snappedGuideX = t.guide;
          snapLabel = t.label;
          break;
        }
      }

      let halfHeightPercent = 0;
      if (overlayImgRef.current && rect.height > 0) {
        const imgRect = overlayImgRef.current.getBoundingClientRect();
        halfHeightPercent = (imgRect.height / (2 * rect.height)) * 100;
      }
      const centerYVal = 50 - halfHeightPercent;

      const yTargets = [
        { val: 5, guide: 5, label: "Bottom 5% (Default)" },
        { val: 8, guide: 8, label: "Bottom 8%" },
        { val: 10, guide: 10, label: "Bottom 10%" },
        { val: 12, guide: 12, label: "Bottom 12%" },
        { val: 16, guide: 16, label: "Bottom 16%" },
        { val: centerYVal, guide: 50, label: "Center Y (50%)" },
      ];

      for (const t of yTargets) {
        if (Math.abs(targetY - t.val) <= SNAP_TOLERANCE_Y) {
          targetY = t.val;
          snappedGuideY = t.guide;
          snapLabel = snapLabel ? `${snapLabel} · ${t.label}` : t.label;
          break;
        }
      }
    }

    setActiveSnapGuides({
      xPercent: snappedGuideX,
      yPercent: snappedGuideY,
      label: snapLabel,
    });

    setDisplayX(Math.min(100, Math.max(-25, targetX)));
    setDisplayY(Math.min(100, Math.max(-25, targetY)));
  };

  const endOverlayDrag = (e: React.PointerEvent<HTMLImageElement>) => {
    if (dragRef.current && e.pointerId === dragRef.current.pointerId) {
      dragRef.current = null;
      setActiveSnapGuides({});
    }
  };

  // ---- Source poster replacement & delete --------------------------------
  const handleReplaceSource = useCallback(
    async (file: File | null) => {
      if (!file) return;
      setBusy("source");
      setError(null);
      try {
        const form = new FormData();
        form.append("image", file);
        if (replaceAsPoster) form.append("set_as_poster", "true");
        const res = await fetch(`/api/v3/assets/${assetId}/title-treatment/source`, {
          method: "POST",
          body: form,
        });
        if (!res.ok) {
          let detail = `HTTP ${res.status}`;
          try {
            const body = (await res.json()) as { detail?: unknown };
            if (typeof body.detail === "string") detail = body.detail;
          } catch {
            // ignore
          }
          throw new Error(`Replace source failed: ${detail}`);
        }
        const data = (await res.json()) as { url: string; width: number; height: number };
        if (data.url) setStoredSourceUrl(data.url);
        onSavedRef.current(currentUrl);
        void loadCurrent();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Replace source failed");
      } finally {
        setBusy(null);
        if (sourceInputRef.current) sourceInputRef.current.value = "";
      }
    },
    [assetId, replaceAsPoster, currentUrl, loadCurrent]
  );

  const executeRemove = useCallback(async () => {
    setBusy("remove");
    setError(null);
    try {
      const res = await fetch(`/api/v3/assets/${assetId}/title-treatment`, { method: "DELETE" });
      if (!res.ok) throw new Error(`Remove failed: HTTP ${res.status}`);
      setCurrentUrl(null);
      setSavedParams(null);
      setPreviewUrl(null);
      onSavedRef.current(null);
      setTab("upload");
      setShowDeleteConfirm(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Remove failed");
    } finally {
      setBusy(null);
    }
  }, [assetId]);

  // ---- Refine canvas session ---------------------------------------------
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

  const updateCursorPos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = editCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const scale = canvas.width > 0 ? rect.width / canvas.width : 1;
    const diameter = Math.max(4, Math.round(brushSize * scale));
    setCursorPos({ x, y, diameter, visible: true });
  };

  useEffect(() => {
    const canvas = editCanvasRef.current;
    if (!canvas || !cursorPos.visible) return;
    const rect = canvas.getBoundingClientRect();
    const scale = canvas.width > 0 ? rect.width / canvas.width : 1;
    setCursorPos((c) => ({ ...c, diameter: Math.max(4, Math.round(brushSize * scale)) }));
  }, [brushSize]);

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
      // ignore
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
    updateCursorPos(e);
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
    updateCursorPos(e);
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
    const activeDirectCut =
      directRemoveBg && directKeyedUrl
        ? directKeyedUrl
        : directPreview
          ? directPreview
          : null;
    const sourceUrl = activeDirectCut || previewUrl || currentUrl;
    if (!sourceUrl) {
      setError("Nothing to refine yet — upload a title logo or extract one first.");
      return;
    }
    setBusy("refine");
    setError(null);
    try {
      lastRefinedUrlRef.current = sourceUrl;
      let objectUrl = activeDirectCut || previewUrl;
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

      // Crop source poster if available to show behind canvas
      const isDirectSource =
        !!(activeDirectCut && directPreview) ||
        savedParams?.mode === "direct";
      const sourcePoster = isDirectSource
        ? directPreview || storedSourceUrl || posterUrl
        : verticalPreview || storedSourceUrl || posterUrl;
      if (sourcePoster) {
        try {
          const pImg = await loadHtmlImage(sourcePoster);
          if (pImg.naturalWidth > 0 && pImg.naturalHeight > 0) {
            const effBox = isDirectSource
              ? { x: 0, y: 0, w: 1, h: 1 }
              : savedParams && typeof savedParams.x === "number" && typeof savedParams.y === "number"
                ? {
                    x: Number(savedParams.x),
                    y: Number(savedParams.y),
                    w: Number(savedParams.w ?? 0.8),
                    h: Number(savedParams.h ?? 0.2),
                  }
                : box;
            const sx = Math.max(0, Math.floor(effBox.x * pImg.naturalWidth));
            const sy = Math.max(0, Math.floor(effBox.y * pImg.naturalHeight));
            const sw = Math.min(Math.ceil(effBox.w * pImg.naturalWidth), pImg.naturalWidth - sx);
            const sh = Math.min(Math.ceil(effBox.h * pImg.naturalHeight), pImg.naturalHeight - sy);
            if (sw > 0 && sh > 0) {
              const bgCanvas = document.createElement("canvas");
              bgCanvas.width = width;
              bgCanvas.height = height;
              const bgCtx = bgCanvas.getContext("2d");
              if (bgCtx) {
                bgCtx.drawImage(pImg, sx, sy, sw, sh, 0, 0, width, height);
                setRefineBgUrl(bgCanvas.toDataURL("image/jpeg", 0.9));
              }
            }
          }
        } catch {
          setRefineBgUrl(null);
        }
      } else {
        setRefineBgUrl(null);
      }

      let live = editCanvasRef.current;
      if (!live) {
        for (let i = 0; i < 40; i++) {
          await new Promise((resolve) => window.setTimeout(resolve, 25));
          live = editCanvasRef.current;
          if (live) break;
        }
      }
      if (!live) {
        if (tab !== "refine") return;
        throw new Error("Refine canvas could not be initialized");
      }
      const lctx = live.getContext("2d", { willReadFrequently: true });
      if (!lctx) throw new Error("Refine canvas could not be initialized");
      live.width = width;
      live.height = height;
      lctx.clearRect(0, 0, width, height);
      lctx.drawImage(pristine, 0, 0);

      const fit = Math.min(1, 960 / width, 440 / height);
      const baseW = Math.max(1, Math.round(width * fit));
      const baseH = Math.max(1, Math.round(height * fit));
      setRefineBase({ w: baseW, h: baseH });
      live.style.width = `${baseW}px`;
      live.style.height = `${baseH}px`;
      setRefineDims({ w: baseW, h: baseH });
      undoRef.current = [];
      redoRef.current = [];
      setCanUndo(false);
      setCanRedo(false);
      setRefineDirty(false);
      setZoom(1);
      setRefineReady(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open pixel editor");
    } finally {
      setBusy(null);
    }
  }, [
    previewUrl,
    currentUrl,
    directRemoveBg,
    directKeyedUrl,
    directPreview,
    tab,
    verticalPreview,
    storedSourceUrl,
    posterUrl,
    box,
    savedParams,
  ]);

  // Ensure refineReady is reset whenever navigating away from the Pixel Editor
  useEffect(() => {
    if (tab !== "refine") {
      setRefineReady(false);
    }
  }, [tab]);

  useEffect(() => {
    const activeDirectCut =
      directRemoveBg && directKeyedUrl
        ? directKeyedUrl
        : directPreview
          ? directPreview
          : null;
    const sourceUrl = activeDirectCut || previewUrl || currentUrl;
    if (
      tab === "refine" &&
      (!refineReady || lastRefinedUrlRef.current !== sourceUrl) &&
      busy !== "refine" &&
      sourceUrl
    ) {
      void openRefine();
    }
  }, [
    tab,
    refineReady,
    busy,
    openRefine,
    previewUrl,
    currentUrl,
    directRemoveBg,
    directKeyedUrl,
    directPreview,
  ]);

  useEffect(() => {
    const canvas = editCanvasRef.current;
    if (!canvas || !refineReady) return;
    let base = refineBase;
    if (!base && canvas.width > 0 && canvas.height > 0) {
      const fit = Math.min(1, 960 / canvas.width, 440 / canvas.height);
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
  }, [zoom, refineReady, refineBase, tab]);

  const handleSaveRefined = useCallback(async () => {
    const canvas = editCanvasRef.current;
    if (!canvas) return;
    setBusy("save");
    setError(null);
    try {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png")
      );
      if (!blob) throw new Error("Could not encode refined overlay");
      const form = new FormData();
      form.append("image", blob, "refined-overlay.png");
      if (directToken) form.append("token", directToken);
      form.append("display_scale", String(displayScale));
      if (displayX != null) form.append("display_x", String(displayX));
      if (displayY != null) form.append("display_y", String(displayY));
      if (displayW != null) form.append("display_w", String(displayW));
      if (displayRot != null) form.append("display_rot", String(displayRot));
      if (box && typeof box.x === "number") {
        form.append("x", String(box.x));
        form.append("y", String(box.y));
        form.append("w", String(box.w));
        form.append("h", String(box.h));
      }
      const activeMode = directRemoveBg ? directMode : mode;
      const activeFeather = directRemoveBg ? directFeather : feather;
      const activeCleanup = directRemoveBg ? directCleanup : cleanup;
      const activeDeclutter = directRemoveBg ? directDeclutter : declutter;
      const activeMatchColor = directRemoveBg ? directMatchColor : matchColor;
      const activeTolerance = directRemoveBg ? directTolerance : tolerance;
      if (activeMode) form.append("mode", activeMode);
      if (typeof activeFeather === "number") form.append("feather", String(activeFeather));
      if (typeof activeCleanup === "number") form.append("threshold", String(activeCleanup));
      if (typeof activeDeclutter === "number") form.append("declutter", String(activeDeclutter));
      if (activeMatchColor.trim()) form.append("match_color", activeMatchColor.trim());
      if (typeof activeTolerance === "number") form.append("tolerance", String(activeTolerance));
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
      setTab("place");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Save failed");
    } finally {
      setBusy(null);
    }
  }, [
    assetId,
    directToken,
    displayScale,
    displayX,
    displayY,
    displayW,
    displayRot,
    box,
    directRemoveBg,
    directMode,
    mode,
    directFeather,
    directCleanup,
    directDeclutter,
    directMatchColor,
    directTolerance,
    feather,
    cleanup,
    declutter,
    matchColor,
    tolerance,
    loadCurrent,
  ]);

  // Helper slider renderer
  const renderSlider = (
    label: string,
    value: number,
    min: number,
    max: number,
    step: number,
    onChange: (v: number) => void,
    format: (v: number) => string
  ) => (
    <div className="space-y-1">
      <div className="flex items-center justify-between font-sans tnum text-[11px] text-text-secondary">
        <span>{label}</span>
        <span className="font-medium text-white">{format(value)}</span>
      </div>
      <Slider
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={onChange}
        ariaLabel={label}
      />
    </div>
  );

  const tabs: Array<{
    id: Tab;
    label: string;
    icon: React.ReactNode;
    enabled: boolean;
  }> = [
    {
      id: "upload",
      label: "Direct Upload",
      icon: <Upload className="h-3.5 w-3.5" />,
      enabled: true,
    },
    {
      id: "extract",
      label: "Poster Extractor",
      icon: <ScanText className="h-3.5 w-3.5" />,
      enabled: true,
    },
    {
      id: "refine",
      label: "Pixel Editor",
      icon: <Brush className="h-3.5 w-3.5" />,
      enabled:
        (directRemoveBg && directKeyedUrl != null) ||
        previewUrl != null ||
        currentUrl != null,
    },
    {
      id: "place",
      label: "Card Placement",
      icon: <Move className="h-3.5 w-3.5" />,
      enabled: true,
    },
  ];

  return (
    <div className="space-y-4 rounded-[14px] border border-architectural-subtle bg-surface p-5">
      {/* Studio Header & Tab Navigation */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <ScanText className="h-4 w-4 text-text-tertiary" />
            <h3 className="font-sans text-[15px] font-semibold text-white">Title Art Studio</h3>
          </div>
          <button
            type="button"
            onClick={() => setCanvasTheme((t) => (t === "dark" ? "light" : "dark"))}
            aria-pressed={canvasTheme === "light"}
            title={
              canvasTheme === "dark"
                ? "Switch canvas background to light checkerboard (reveals dark lettering & remnants across all surfaces)"
                : "Switch canvas background to dark checkerboard (reveals light lettering & highlights)"
            }
            className={`flex h-7 items-center gap-1.5 rounded-[7px] border px-2 text-[11px] font-medium transition-all ${
              canvasTheme === "light"
                ? "border-amber-400/40 bg-amber-400/10 text-amber-200 shadow-sm"
                : "border-architectural-subtle text-text-secondary hover:border-[#444] hover:text-white"
            }`}
          >
            {canvasTheme === "light" ? (
              <Sun className="h-3 w-3 text-amber-400" />
            ) : (
              <Moon className="h-3 w-3 text-text-tertiary" />
            )}
            <span>Grid: {canvasTheme === "light" ? "Light" : "Dark"}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Title Art Studio Tabs">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              disabled={!t.enabled || busy === "refine"}
              onClick={() => {
                if (t.id === "refine") {
                  setRefineReady(false);
                }
                setTab(t.id);
              }}
              aria-selected={t.id === tab}
              className={`flex items-center gap-1.5 rounded-[8px] px-3 py-1.5 text-xs font-semibold transition-all duration-150 ease-out disabled:cursor-not-allowed disabled:opacity-35 ${
                t.id === tab
                  ? "bg-white text-black shadow-sm"
                  : "border border-architectural-subtle text-text-secondary hover:border-[#333333] hover:text-white"
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Persistent Status / Active Overlay Overview Card */}
      {currentUrl ? (
        <div className="flex flex-col gap-3 rounded-[10px] border border-white/10 bg-[#0a0a0a] p-3 sm:flex-row sm:items-center">
          <div
            className="relative flex h-14 w-32 shrink-0 items-center justify-center overflow-hidden rounded-[7px] border border-white/10 p-1"
            style={checkerStyle}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={currentUrl}
              alt={`${assetTitle} active title treatment`}
              className="h-full w-full object-contain"
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="flex items-center gap-1.5 font-sans text-xs font-semibold text-white">
                <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)]" />
                Active Title Treatment
              </span>
              <span className="rounded-[4px] border border-white/10 bg-white/5 px-1.5 py-0.5 font-sans tnum text-[10px] text-text-secondary">
                {savedParams?.mode === "direct"
                  ? "Direct Upload"
                  : savedParams?.mode === "manual"
                    ? "Direct / Refined"
                    : savedParams?.mode === "color_match"
                      ? "Color Match"
                      : savedParams?.mode
                        ? savedParams.mode
                        : "Active"}
              </span>
            </div>
            <p className="mt-1 truncate font-sans tnum text-[11px] text-text-secondary">
              {savedParams &&
              [savedParams.x, savedParams.y, savedParams.w, savedParams.h].every(
                (v) => typeof v === "number"
              )
                ? `Extracted box ${Math.round((savedParams.x as number) * 100)}%/${Math.round(
                    (savedParams.y as number) * 100
                  )}% · scale ${Math.round(displayScale * 100)}%${placementSummary}`
                : `Saved overlay · scale ${Math.round(displayScale * 100)}%${placementSummary}`}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setRefineReady(false);
                setTab("refine");
              }}
              title="Open pixel brush refiner"
              className={`flex h-8 items-center gap-1.5 rounded-[7px] border px-2.5 text-xs font-medium transition-colors ${
                tab === "refine"
                  ? "border-white bg-white/10 text-white"
                  : "border-architectural-subtle text-text-secondary hover:border-[#333] hover:text-white"
              }`}
            >
              <Brush className="h-3.5 w-3.5" />
              <span>Refine</span>
            </button>
            <button
              type="button"
              onClick={() => setTab("place")}
              title="Position and scale on card preview"
              className={`flex h-8 items-center gap-1.5 rounded-[7px] border px-2.5 text-xs font-medium transition-colors ${
                tab === "place"
                  ? "border-white bg-white/10 text-white"
                  : "border-architectural-subtle text-text-secondary hover:border-[#333] hover:text-white"
              }`}
            >
              <Move className="h-3.5 w-3.5" />
              <span>Place</span>
            </button>
            <button
              type="button"
              onClick={() => setShowDeleteConfirm(true)}
              title="Remove title treatment"
              aria-label="Remove title treatment overlay"
              className="flex h-8 w-8 items-center justify-center rounded-[7px] border border-architectural-subtle text-text-secondary transition-colors hover:border-[#FF4D4D]/40 hover:text-[#FF4D4D]"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-3 rounded-[10px] border border-dashed border-architectural-subtle bg-black/40 px-4 py-3">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/5 text-text-tertiary">
            <ScanText className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="font-sans text-xs font-medium text-white">Default Typography Active</p>
            <p className="text-[11px] text-text-secondary">
              Standard text headline is currently shown on the card. Upload a transparent logo or extract one below.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between rounded-[8px] border border-[#FF4D4D]/40 bg-[#FF4D4D]/10 px-3 py-2 font-sans text-xs text-white">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-white/60 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* TAB 1: DIRECT UPLOAD */}
      {tab === "upload" && (
        <div className="space-y-4">
          <input
            ref={directInputRef}
            type="file"
            accept="image/*"
            onChange={handleDirectFileChange}
            className="hidden"
          />

          {/* Active Title Treatment Installed Notice when no file staged yet */}
          {currentUrl && !directPreview && (
            <div className="flex flex-col gap-3 rounded-[10px] border border-cyan-500/20 bg-cyan-950/20 p-3.5 sm:flex-row sm:items-center">
              <div
                className="relative flex h-14 w-28 shrink-0 items-center justify-center overflow-hidden rounded-[7px] border border-white/10 p-1"
                style={checkerStyle}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={currentUrl}
                  alt={`${assetTitle} live title treatment`}
                  className="h-full w-full object-contain"
                />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="flex items-center gap-1.5 font-sans text-xs font-semibold text-white">
                    <span className="h-2 w-2 rounded-full bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.6)]" />
                    Active Title Art Installed
                  </span>
                  <span className="rounded-[4px] border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 font-sans text-[10px] text-cyan-300">
                    Live Across App
                  </span>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-text-secondary">
                  Uploading a new image below will overwrite this artwork across Movie Hero, Cards, Watchlist, Player, and Convex.
                </p>
              </div>
            </div>
          )}

          {!directPreview ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDirectDragging(true);
              }}
              onDragLeave={() => setDirectDragging(false)}
              onDrop={handleDrop}
              onClick={() => directInputRef.current?.click()}
              className={`group relative flex cursor-pointer flex-col items-center justify-center rounded-[12px] border-2 border-dashed p-8 text-center transition-all duration-150 ${
                directDragging
                  ? "border-white bg-white/10"
                  : "border-architectural-subtle bg-black/50 hover:border-[#444] hover:bg-black/80"
              }`}
            >
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-white/5 transition-transform group-hover:scale-105">
                {currentUrl ? (
                  <RefreshCw className="h-6 w-6 text-text-secondary group-hover:text-white" />
                ) : (
                  <Upload className="h-6 w-6 text-text-secondary group-hover:text-white" />
                )}
              </div>
              <p className="font-sans text-[13px] font-semibold text-white">
                {currentUrl ? (
                  <>Drop replacement logo or artwork here, or <span className="underline underline-offset-2">browse</span></>
                ) : (
                  <>Drop title logo or artwork here, or <span className="underline underline-offset-2">browse</span></>
                )}
              </p>
              <p className="mt-1 font-sans text-xs text-text-secondary">
                Accepts any image format (PNG, WebP, JPEG, AVIF, TIFF, BMP) · Up to 20 MB
              </p>
              <p className="mt-3 inline-flex items-center gap-1.5 rounded-[6px] bg-white/5 px-2.5 py-1 text-[11px] text-text-tertiary">
                <Wand2 className="h-3 w-3 text-cyan-400" />
                Supports transparent logos or automated background removal with keying dials
              </p>
            </div>
          ) : (
            <div className="space-y-4 rounded-[12px] border border-architectural-subtle bg-black/60 p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="font-sans text-xs font-semibold text-white">
                    {currentUrl ? "Replacement Title Art Staged" : "Title Art Preview"}
                  </span>
                  {currentUrl && (
                    <span className="rounded-[4px] border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-sans text-[10px] text-amber-300">
                      Ready to Replace
                    </span>
                  )}
                  {directRemoveBg && (
                    <span className="rounded-[4px] border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 font-sans text-[10px] text-cyan-300">
                      Background Keyed
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDirectFile(null);
                    setDirectPreview(null);
                    setDirectImgDims(null);
                    setDirectRemoveBg(false);
                    if (directKeyedUrl) URL.revokeObjectURL(directKeyedUrl);
                    setDirectKeyedUrl(null);
                    setDirectToken(null);
                    if (directInputRef.current) directInputRef.current.value = "";
                  }}
                  className="flex items-center gap-1 text-[11px] text-text-secondary hover:text-white"
                >
                  <X className="h-3 w-3" />
                  Clear
                </button>
              </div>

              {/* BACKGROUND REMOVAL / KEYING TOOL CARD */}
              <div className="rounded-[10px] border border-white/10 bg-black/40 p-3.5 space-y-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-7 w-7 items-center justify-center rounded-md bg-cyan-500/10 text-cyan-400">
                      <Wand2 className="h-4 w-4" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-sans text-xs font-semibold text-white">
                          Background Removal (Keying)
                        </span>
                        {directRemoveBg && (
                          <span className="rounded bg-cyan-500/20 px-1.5 py-0.2 font-sans text-[10px] text-cyan-300">
                            Active
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-text-secondary">
                        Isolate lettering from solid or complex backgrounds
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setDirectRemoveBg((prev) => !prev)}
                      className={`flex h-7 items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-all ${
                        directRemoveBg
                          ? "border border-cyan-500/50 bg-cyan-500/20 text-cyan-200 shadow-[0_0_10px_rgba(6,182,212,0.2)]"
                          : "border border-architectural-subtle bg-white/5 text-text-secondary hover:border-[#444] hover:text-white"
                      }`}
                    >
                      <Wand2 className="h-3 w-3" />
                      {directRemoveBg ? "Keying ON" : "Remove Background"}
                    </button>
                  </div>
                </div>

                {directRemoveBg && (
                  <div className="space-y-3 border-t border-white/5 pt-3">
                    {/* Extraction Engine Toggle */}
                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-1.5">
                        <span className="font-sans text-[11px] text-text-secondary">Extraction Engine</span>
                        {directMode === "ai" && (
                          <span className="flex items-center gap-1 rounded bg-cyan-500/10 px-1.5 py-0.5 font-sans text-[9px] font-medium text-cyan-300">
                            <Sparkles className="h-2.5 w-2.5 text-cyan-400" />
                            U2-Net AI
                          </span>
                        )}
                        {directMode === "color_match" && (
                          <span className="flex items-center gap-1 rounded bg-emerald-500/10 px-1.5 py-0.5 font-sans text-[9px] font-medium text-emerald-300">
                            <Pipette className="h-2.5 w-2.5 text-emerald-400" />
                            CIELAB ΔE Color Match
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 rounded-[7px] border border-architectural-subtle bg-black/60 p-0.5">
                        {(
                          [
                            { id: "ai", label: "AI Neural" },
                            { id: "color_match", label: "Color Match" },
                            { id: "keyed", label: "Color Keyed" },
                            { id: "flat", label: "Flat Cutout" },
                          ] as const
                        ).map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => setDirectMode(m.id)}
                            className={`flex items-center gap-1 rounded-[5px] px-2.5 py-1 text-[11px] font-medium transition-colors ${
                              directMode === m.id
                                ? "bg-white text-black shadow-sm"
                                : "text-text-secondary hover:text-white"
                            }`}
                          >
                            {m.id === "ai" && <Sparkles className="h-3 w-3 text-cyan-400" />}
                            {m.id === "color_match" && <Pipette className="h-3 w-3 text-emerald-400" />}
                            {m.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Color Match Target Backdrop Color Picker */}
                    {directMode === "color_match" && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-emerald-500/20 bg-emerald-950/20 px-3 py-2 text-xs">
                        <div className="flex items-center gap-2.5">
                          <div className="relative flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/20 shadow-sm">
                            <input
                              type="color"
                              value={directMatchColor || "#14191f"}
                              onChange={(e) => setDirectMatchColor(e.target.value)}
                              className="absolute -inset-2 h-10 w-10 cursor-pointer opacity-0"
                              title="Pick background color to remove"
                            />
                            <div
                              className="h-full w-full rounded-full"
                              style={{ backgroundColor: directMatchColor || "#14191f" }}
                            />
                          </div>
                          <div className="flex flex-col">
                            <div className="flex items-center gap-1.5 font-sans font-medium text-white">
                              <span>Target Backdrop Color:</span>
                              <span className="font-mono text-emerald-300">
                                {directMatchColor ? directMatchColor.toUpperCase() : "Auto (Perimeter Samples)"}
                              </span>
                            </div>
                            <span className="text-[10px] text-text-secondary">
                              {directMatchColor
                                ? "Matching custom hex tone"
                                : "Auto-samples background tone from image borders & corners"}
                            </span>
                          </div>
                        </div>

                        {directMatchColor && (
                          <button
                            type="button"
                            onClick={() => setDirectMatchColor("")}
                            className="rounded-[5px] border border-white/10 bg-white/5 px-2 py-0.5 font-sans text-[10px] text-text-secondary hover:border-white/20 hover:text-white"
                          >
                            Reset to Auto
                          </button>
                        )}
                      </div>
                    )}

                    {/* Dials: Color Tolerance OR Background Cleanup, Declutter, Feather */}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div>
                        {directMode === "color_match"
                          ? renderSlider(
                              "Color Tolerance (ΔE)",
                              directTolerance,
                              5,
                              60,
                              1,
                              setDirectTolerance,
                              (v) => String(v)
                            )
                          : renderSlider(
                              "Background Cleanup",
                              directCleanup ?? 0,
                              0,
                              80,
                              1,
                              (v) => setDirectCleanup(v === 0 ? null : v),
                              (v) => (v === 0 ? "Auto" : String(v))
                            )}
                      </div>
                      <div>
                        {renderSlider(
                          "Remnant Declutter",
                          directDeclutter,
                          0,
                          3,
                          1,
                          setDirectDeclutter,
                          (v) => DECLUTTER_LABELS[Math.round(v)] ?? String(Math.round(v))
                        )}
                      </div>
                      <div>
                        {renderSlider(
                          "Edge Feather",
                          directFeather,
                          0,
                          4,
                          1,
                          setDirectFeather,
                          (v) => `${v} px`
                        )}
                      </div>
                    </div>

                    {/* Quick action buttons */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/5 pt-2 text-[11px]">
                      <span className="text-text-tertiary">Fine-tuning options:</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setRefineReady(false);
                            setTab("refine");
                          }}
                          className="flex items-center gap-1.5 rounded-[6px] border border-architectural-subtle bg-white/5 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:border-[#444] hover:bg-white/10"
                        >
                          <Brush className="h-3 w-3 text-cyan-400" />
                          Refine pixels in editor
                        </button>
                        <button
                          type="button"
                          onClick={handleTransferToExtractor}
                          className="flex items-center gap-1.5 rounded-[6px] border border-architectural-subtle bg-white/5 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:border-[#444] hover:bg-white/10"
                        >
                          <Scissors className="h-3 w-3 text-amber-400" />
                          Open in Poster Extractor
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Side-by-side comparison if replacing active title art */}
              {currentUrl ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {/* Left: Current Live Art */}
                  <div className="flex flex-col gap-2 rounded-[10px] border border-white/10 bg-black/40 p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-sans text-[11px] font-semibold text-text-secondary">
                        Current Live Art
                      </span>
                      <span className="rounded bg-white/5 px-1.5 py-0.5 font-sans text-[10px] text-emerald-400">
                        Active Everywhere
                      </span>
                    </div>
                    <div
                      className="relative flex h-36 w-full items-center justify-center overflow-hidden rounded-[8px] border border-white/10 p-2"
                      style={checkerStyle}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={currentUrl}
                        alt="Current live title art"
                        className="max-h-32 max-w-full object-contain"
                      />
                    </div>
                    <p className="font-sans text-[10px] text-text-tertiary">
                      Currently active on Hero, Cards, and Convex.
                    </p>
                  </div>

                  {/* Right: New Replacement Art */}
                  <div className="flex flex-col gap-2 rounded-[10px] border border-cyan-500/30 bg-cyan-950/10 p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-sans text-[11px] font-semibold text-cyan-300">
                        New Replacement Art
                      </span>
                      <span className="rounded bg-cyan-500/10 px-1.5 py-0.5 font-sans text-[10px] text-cyan-300">
                        {directRemoveBg ? "Keyed Cutout" : "Staged"}
                      </span>
                    </div>
                    <div
                      className="relative flex h-36 w-full items-center justify-center overflow-hidden rounded-[8px] border border-cyan-500/30 p-2"
                      style={checkerStyle}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={
                          directRemoveBg && directKeyedUrl
                            ? directKeyedUrl
                            : directPreview ?? ""
                        }
                        alt="Replacement title art preview"
                        className="max-h-32 max-w-full object-contain"
                      />
                      {directKeying && (
                        <div className="absolute inset-0 flex items-center justify-center bg-black/50 backdrop-blur-[1px]">
                          <div className="flex items-center gap-1.5 rounded-full border border-cyan-500/30 bg-black/80 px-2.5 py-1 text-[11px] text-cyan-300">
                            <Loader2 className="h-3 w-3 animate-spin" />
                            Removing background...
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-text-secondary">
                      <span className="truncate font-sans font-medium text-white">{directFile?.name}</span>
                      <div className="flex items-center gap-2 font-sans tnum text-text-tertiary">
                        {directImgDims && (
                          <span>
                            {directImgDims.w} × {directImgDims.h} px
                          </span>
                        )}
                        {directFile && <span>{Math.round(directFile.size / 1024)} KB</span>}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                /* Single Preview Stage when setting up initial title art */
                <>
                  <div
                    className="relative flex min-h-44 max-h-60 w-full items-center justify-center overflow-hidden rounded-[8px] border border-white/10 p-4"
                    style={checkerStyle}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={
                        directRemoveBg && directKeyedUrl
                          ? directKeyedUrl
                          : directPreview ?? ""
                      }
                      alt="Direct upload preview"
                      className="max-h-52 max-w-full object-contain"
                    />
                    {directKeying && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/50 backdrop-blur-[1px]">
                        <div className="flex items-center gap-1.5 rounded-full border border-cyan-500/30 bg-black/80 px-3 py-1.5 text-xs text-cyan-300">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          Removing background...
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/5 pt-2 text-[11px] text-text-secondary">
                    <span className="truncate font-sans font-medium text-white">{directFile?.name}</span>
                    <div className="flex items-center gap-3 font-sans tnum text-text-tertiary">
                      {directImgDims && (
                        <span>
                          {directImgDims.w} × {directImgDims.h} px
                        </span>
                      )}
                      {directFile && <span>{Math.round(directFile.size / 1024)} KB</span>}
                    </div>
                  </div>
                </>
              )}

              {/* App-wide replacement warning banner if currentUrl exists */}
              {currentUrl && (
                <div className="flex items-start gap-2.5 rounded-[8px] border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-200">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <span className="leading-relaxed">
                    <strong>Replacing Active Title Art:</strong> Uploading this image will replace the active title treatment everywhere across the entire application (Movie Hero, Cards, Watchlist, Player, and Convex).
                  </span>
                </div>
              )}

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => directInputRef.current?.click()}
                  className="h-10 rounded-[8px] border border-architectural-subtle px-4 text-xs font-medium text-text-secondary transition-colors hover:border-[#333] hover:text-white"
                >
                  Choose different file
                </button>
                <button
                  type="button"
                  disabled={busy === "save" || directKeying}
                  onClick={() => {
                    if (currentUrl) {
                      setShowReplaceConfirm(true);
                    } else {
                      void handleDirectSave();
                    }
                  }}
                  className={`sr-focusable flex h-10 flex-1 items-center justify-center gap-2 rounded-[8px] px-4 font-sans text-xs font-semibold transition-colors disabled:opacity-40 ${
                    currentUrl
                      ? "bg-amber-400 text-black hover:bg-amber-300"
                      : "bg-white text-black hover:bg-[#E8E8E8]"
                  }`}
                >
                  {busy === "save" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : currentUrl ? (
                    <RefreshCw className="h-4 w-4" />
                  ) : (
                    <Check className="h-4 w-4" />
                  )}
                  {currentUrl ? "Replace Title Art Across App" : "Upload & Set Title Art"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: POSTER EXTRACTOR */}
      {tab === "extract" && (
        <div className="space-y-4">
          <input
            ref={verticalInputRef}
            type="file"
            accept="image/*"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setVerticalFile(f);
              setToken(null);
              setPreviewUrl(null);
            }}
            className="hidden"
          />

          {!token ? (
            <div className="space-y-3">
              <p className="text-[11px] leading-relaxed text-text-secondary">
                Select an artwork or poster image to automatically detect and extract the title lettering.
              </p>

              <button
                type="button"
                onClick={() => verticalInputRef.current?.click()}
                className="w-full rounded-[8px] border border-dashed border-architectural-subtle bg-[#000000] px-4 py-3 text-xs font-medium text-white transition-colors duration-150 ease-out hover:border-[#333333]"
              >
                {verticalFile ? verticalFile.name : "Choose artwork or poster to extract from"}
              </button>

              {verticalPreview && (
                <div className="relative overflow-hidden rounded-[8px] border border-architectural-subtle">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={verticalPreview}
                    alt="Vertical poster"
                    className="max-h-72 w-full object-contain bg-black"
                  />
                  {imgSize && (
                    <div
                      className="pointer-events-none absolute border-2 border-white/60"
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

              <div className="flex flex-col gap-2 sm:flex-row">
                <button
                  type="button"
                  disabled={!verticalFile || busy === "detect"}
                  onClick={() => void handleDetect()}
                  className={`sr-focusable relative flex h-10 flex-1 items-center justify-center gap-2 overflow-hidden rounded-[8px] bg-white px-4 font-sans text-xs font-semibold text-black transition-all duration-150 ease-out ${
                    !verticalFile
                      ? "opacity-40 cursor-not-allowed"
                      : busy === "detect"
                        ? "cursor-wait"
                        : "hover:bg-[#E8E8E8]"
                  }`}
                >
                  {busy === "detect" && detectProgress != null && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-0 origin-left bg-black/20 transition-transform duration-200 ease-out"
                      style={
                        detectAnalyzing
                          ? undefined
                          : { transform: `scaleX(${Math.max(0.04, Math.min(1, detectProgress))})` }
                      }
                    />
                  )}
                  {busy === "detect" && detectAnalyzing && (
                    <span aria-hidden="true" className="absolute inset-0 bg-black/15 animate-pulse" />
                  )}
                  {busy === "detect" && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-0 -translate-x-full animate-shimmer bg-gradient-to-r from-transparent via-black/20 to-transparent"
                    />
                  )}
                  <span className="relative z-10 flex items-center gap-2">
                    {busy === "detect" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {busy === "detect"
                      ? detectAnalyzing
                        ? "Detecting title band…"
                        : detectProgress != null
                          ? `Uploading poster ${Math.round(detectProgress * 100)}%`
                          : "Detecting title band…"
                      : "Detect title band"}
                  </span>
                </button>

                {currentUrl && (
                  <button
                    type="button"
                    disabled={busy === "edit"}
                    onClick={() => void handleEditExisting()}
                    className="flex h-10 items-center justify-center gap-1.5 rounded-[8px] border border-architectural-subtle px-4 text-xs font-medium text-white transition-colors hover:border-[#333] disabled:opacity-40"
                  >
                    {busy === "edit" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Pencil className="h-3.5 w-3.5" />
                    )}
                    Re-open saved extraction dials
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {/* Column 1: Dual Visual Previews */}
                <div className="space-y-3">
                  <div className="overflow-hidden rounded-[8px] border border-architectural-subtle bg-black">
                    <div
                      className="relative mx-auto w-full max-w-xs"
                      style={
                        imgSize && imgSize.w > 0 && imgSize.h > 0
                          ? { aspectRatio: `${imgSize.w} / ${imgSize.h}` }
                          : { aspectRatio: "3 / 4" }
                      }
                    >
                      {verticalPreview || storedSourceUrl || posterUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={verticalPreview || storedSourceUrl || posterUrl || ""}
                          alt="Source poster with cut box"
                          className="absolute inset-0 h-full w-full object-contain"
                        />
                      ) : (
                        <div className="absolute inset-0 flex items-center justify-center px-6 text-center font-sans tnum text-[10px] leading-relaxed text-text-tertiary">
                          Source poster preview
                        </div>
                      )}
                      <div
                        className="pointer-events-none absolute border-2 border-white/70 bg-white/10"
                        style={{
                          left: `${box.x * 100}%`,
                          top: `${box.y * 100}%`,
                          width: `${box.w * 100}%`,
                          height: `${box.h * 100}%`,
                        }}
                      />
                    </div>
                    <div className="border-t border-white/5 px-3 py-1.5 font-sans tnum text-[10px] tabular-nums text-text-secondary">
                      {`Cut box · left ${Math.round(box.x * 100)}% · top ${Math.round(
                        box.y * 100
                      )}% · ${Math.round(box.w * 100)}% × ${Math.round(box.h * 100)}%`}
                    </div>
                  </div>

                  <div
                    className="relative flex min-h-36 items-center justify-center overflow-hidden rounded-[8px] border border-architectural-subtle p-3"
                    style={checkerStyle}
                  >
                    <button
                      type="button"
                      onClick={() => setCanvasTheme((t) => (t === "dark" ? "light" : "dark"))}
                      title={`Switch canvas background to ${canvasTheme === "dark" ? "light" : "dark"} checkerboard`}
                      className="absolute right-2 top-2 z-10 flex items-center gap-1.5 rounded-[6px] border border-white/10 bg-black/75 px-2 py-1 font-sans text-[10px] font-medium text-text-secondary shadow-sm backdrop-blur transition-colors hover:border-white/20 hover:text-white"
                    >
                      {canvasTheme === "light" ? (
                        <Sun className="h-3 w-3 text-amber-400" />
                      ) : (
                        <Moon className="h-3 w-3 text-text-tertiary" />
                      )}
                      <span>{canvasTheme === "light" ? "Light" : "Dark"}</span>
                    </button>
                    {previewUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={previewUrl}
                        alt="Title treatment preview"
                        className="max-h-36 object-contain"
                        draggable={false}
                      />
                    ) : (
                      <span className="px-4 text-center font-sans tnum text-[11px] text-text-tertiary">
                        Move sliders to refresh preview live
                      </span>
                    )}
                  </div>
                </div>

                {/* Column 2: Extractor Tuning Controls */}
                <div className="space-y-3.5">
                  <div className="space-y-2.5 rounded-[10px] border border-white/5 bg-black/40 p-3">
                    <span className="font-sans text-[11px] font-semibold uppercase tracking-wider text-text-secondary">
                      Crop Box Bounds
                    </span>
                    <div className="grid grid-cols-2 gap-3">
                      {renderSlider(
                        "Left",
                        box.x,
                        0,
                        0.9,
                        0.005,
                        (v) => setBox((b) => ({ ...b, x: v })),
                        (v) => `${Math.round(v * 100)}%`
                      )}
                      {renderSlider(
                        "Top",
                        box.y,
                        0,
                        0.9,
                        0.005,
                        (v) => setBox((b) => ({ ...b, y: v })),
                        (v) => `${Math.round(v * 100)}%`
                      )}
                      {renderSlider(
                        "Width",
                        box.w,
                        0.05,
                        1,
                        0.005,
                        (v) => setBox((b) => ({ ...b, w: v })),
                        (v) => `${Math.round(v * 100)}%`
                      )}
                      {renderSlider(
                        "Height",
                        box.h,
                        0.02,
                        1,
                        0.005,
                        (v) => setBox((b) => ({ ...b, h: v })),
                        (v) => `${Math.round(v * 100)}%`
                      )}
                    </div>
                  </div>

                  <div className="space-y-3 rounded-[10px] border border-white/5 bg-black/40 p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-sans text-[11px] font-semibold uppercase tracking-wider text-text-secondary">
                        Extraction Engine & Declutter
                      </span>
                      {mode === "ai" && (
                        <span className="flex items-center gap-1 rounded bg-cyan-500/10 px-2 py-0.5 font-sans text-[10px] font-medium text-cyan-300">
                          <Sparkles className="h-3 w-3 text-cyan-400" />
                          U2-Net AI Neural Matting
                        </span>
                      )}
                      {mode === "color_match" && (
                        <span className="flex items-center gap-1 rounded bg-emerald-500/10 px-2 py-0.5 font-sans text-[10px] font-medium text-emerald-300">
                          <Pipette className="h-3 w-3 text-emerald-400" />
                          CIELAB ΔE Color Match
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          { id: "ai", label: "AI Neural Matting" },
                          { id: "color_match", label: "Color Match" },
                          { id: "keyed", label: "Color Keyed" },
                          { id: "flat", label: "Flat Crop" },
                        ] as const
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          aria-pressed={mode === m.id}
                          onClick={() => setMode(m.id)}
                          className={`flex items-center gap-1.5 rounded-[7px] px-3 py-1.5 text-xs font-medium transition-colors ${
                            mode === m.id
                              ? "bg-white text-black shadow-sm"
                              : "border border-architectural-subtle text-text-secondary hover:text-white"
                          }`}
                        >
                          {m.id === "ai" && <Sparkles className="h-3 w-3 text-cyan-500" />}
                          {m.id === "color_match" && <Pipette className="h-3 w-3 text-emerald-500" />}
                          {m.label}
                        </button>
                      ))}
                      <div className="ml-auto flex w-36 items-center gap-2">
                        <span className="font-sans tnum text-[11px] text-text-tertiary">Feather</span>
                        <div className="w-full">
                          <Slider
                            value={feather}
                            min={0}
                            max={4}
                            step={1}
                            onChange={(next) => setFeather(next)}
                            ariaLabel="Edge feather"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Color Match Target Backdrop Color Picker */}
                    {mode === "color_match" && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-emerald-500/20 bg-emerald-950/20 px-3 py-2 text-xs">
                        <div className="flex items-center gap-2.5">
                          <div className="relative flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/20 shadow-sm">
                            <input
                              type="color"
                              value={matchColor || "#14191f"}
                              onChange={(e) => setMatchColor(e.target.value)}
                              className="absolute -inset-2 h-10 w-10 cursor-pointer opacity-0"
                              title="Pick background color to remove"
                            />
                            <div
                              className="h-full w-full rounded-full"
                              style={{ backgroundColor: matchColor || "#14191f" }}
                            />
                          </div>
                          <div className="flex flex-col">
                            <div className="flex items-center gap-1.5 font-sans font-medium text-white">
                              <span>Target Backdrop Color:</span>
                              <span className="font-mono text-emerald-300">
                                {matchColor ? matchColor.toUpperCase() : "Auto (Perimeter Samples)"}
                              </span>
                            </div>
                            <span className="text-[10px] text-text-secondary">
                              {matchColor
                                ? "Matching custom hex tone"
                                : "Auto-samples background tone from crop borders & corners"}
                            </span>
                          </div>
                        </div>

                        {matchColor && (
                          <button
                            type="button"
                            onClick={() => setMatchColor("")}
                            className="rounded-[5px] border border-white/10 bg-white/5 px-2 py-0.5 font-sans text-[10px] text-text-secondary hover:border-white/20 hover:text-white"
                          >
                            Reset to Auto
                          </button>
                        )}
                      </div>
                    )}

                    {mode === "color_match" ? (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between font-sans tnum text-[11px] text-text-secondary">
                          <span>Color Tolerance (ΔE)</span>
                          <span className="font-medium text-white">{tolerance}</span>
                        </div>
                        <Slider
                          value={tolerance}
                          min={5}
                          max={60}
                          step={1}
                          onChange={(next) => setTolerance(next)}
                          ariaLabel="Color match tolerance"
                        />
                        <p className="font-sans tnum text-[10px] text-text-tertiary">
                          Perceptual color distance threshold: 18 is ideal for solid backdrops; raise if shadows or halos remain.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between font-sans tnum text-[11px] text-text-secondary">
                          <span>Background Cleanup</span>
                          <span className="font-medium text-white">
                            {cleanup == null ? "Auto" : Math.round(cleanup)}
                          </span>
                        </div>
                        <Slider
                          value={cleanup ?? 120}
                          min={0}
                          max={400}
                          step={5}
                          onChange={(next) => setCleanup(next)}
                          ariaLabel="Background cleanup strength"
                        />
                        <p className="font-sans tnum text-[10px] text-text-tertiary">
                          {mode === "ai"
                            ? "Adjusts AI alpha cutoff: raise to dissolve background wash/halo; lower to preserve delicate serifs"
                            : "Raise to dissolve background wash; letter cores survive longest"}
                        </p>
                      </div>
                    )}

                    <div>
                      {renderSlider(
                        "Remnant Declutter",
                        declutter,
                        0,
                        3,
                        1,
                        setDeclutter,
                        (v) => DECLUTTER_LABELS[Math.round(v)] ?? `${Math.round(v)}`
                      )}
                      <p className="mt-1 font-sans tnum text-[10px] text-text-tertiary">
                        {mode === "ai"
                          ? "Deep typographic component isolation: filters out actor billing, credit blocks, and stray texture"
                          : mode === "color_match"
                            ? "Eliminates detached background islands or speckles using typographic shape analysis"
                            : "Dissolves big background remnants (wires, textures) judged by letterform shape"}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={!previewUrl && !currentUrl}
                      onClick={() => {
                        setRefineReady(false);
                        setTab("refine");
                      }}
                      className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-architectural-subtle px-3 text-xs font-semibold text-white transition-colors hover:border-[#333333] disabled:opacity-40"
                    >
                      <Brush className="h-3.5 w-3.5" />
                      Refine pixels
                    </button>
                    <button
                      type="button"
                      disabled={!token || busy === "save"}
                      onClick={() => void handleSaveExtractor()}
                      className="sr-focusable flex h-10 flex-1 items-center justify-center gap-2 rounded-[8px] bg-white px-3 font-sans text-xs font-semibold text-black transition-colors hover:bg-[#E8E8E8] disabled:opacity-40"
                    >
                      {busy === "save" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Save & Place
                    </button>
                    <button
                      type="button"
                      onClick={() => setToken(null)}
                      title="Choose a different poster"
                      className="flex h-10 items-center justify-center rounded-[8px] border border-architectural-subtle px-3 text-xs text-text-secondary hover:text-white"
                    >
                      Reset
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: PIXEL REFINEMENT EDITOR */}
      {tab === "refine" && (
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
                className={`flex items-center gap-1.5 rounded-[8px] px-3 py-1.5 text-xs font-medium transition-colors ${
                  refineTool === id
                    ? "bg-white text-black"
                    : "border border-architectural-subtle text-text-secondary hover:text-white"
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
                className="flex h-8 w-8 items-center justify-center rounded-[8px] border border-architectural-subtle text-text-secondary transition-colors hover:text-white disabled:opacity-40"
              >
                <Undo2 className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={redoStroke}
                disabled={!canRedo}
                aria-label="Redo brush stroke"
                className="flex h-8 w-8 items-center justify-center rounded-[8px] border border-architectural-subtle text-text-secondary transition-colors hover:text-white disabled:opacity-40"
              >
                <Redo2 className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(4, z * 2))}
                disabled={zoom >= 4}
                aria-label="Zoom in"
                className="flex h-8 w-8 items-center justify-center rounded-[8px] border border-architectural-subtle text-text-secondary transition-colors hover:text-white disabled:opacity-40"
              >
                <ZoomIn className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoom(1)}
                disabled={zoom <= 1}
                aria-label="Reset zoom"
                className="flex h-8 w-8 items-center justify-center rounded-[8px] border border-architectural-subtle text-text-secondary transition-colors hover:text-white disabled:opacity-40"
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setRefineBg((b) => (b === "poster" ? "checker" : "poster"))}
                aria-pressed={refineBg === "poster"}
                title={refineBg === "poster" ? "Poster overlay is active (click to switch to grid only)" : "Grid only (click to enable poster overlay)"}
                className={`flex h-8 items-center gap-1.5 rounded-[8px] border px-2.5 text-xs font-medium transition-colors ${
                  refineBg === "poster"
                    ? "border-cyan-400/40 bg-cyan-950/40 text-cyan-200 shadow-sm"
                    : "border-architectural-subtle text-text-secondary hover:text-white"
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                <span>Poster: {refineBg === "poster" ? "ON" : "OFF"}</span>
              </button>
              <button
                type="button"
                onClick={() => setCanvasTheme((t) => (t === "dark" ? "light" : "dark"))}
                aria-pressed={canvasTheme === "light"}
                title={
                  canvasTheme === "dark"
                    ? "Switch to light checkerboard canvas (reveals dark lettering & remnants to erase)"
                    : "Switch to dark checkerboard canvas (reveals light lettering & highlights)"
                }
                className={`flex h-8 items-center gap-1.5 rounded-[8px] border px-2.5 text-xs font-medium transition-colors ${
                  canvasTheme === "light"
                    ? "border-amber-400/40 bg-amber-400/10 text-amber-200 shadow-sm"
                    : "border-architectural-subtle text-text-secondary hover:text-white"
                }`}
              >
                {canvasTheme === "light" ? (
                  <Sun className="h-3.5 w-3.5 text-amber-400" />
                ) : (
                  <Moon className="h-3.5 w-3.5 text-text-tertiary" />
                )}
                <span>Canvas: {canvasTheme === "light" ? "Light" : "Dark"}</span>
              </button>
            </div>

            <div className="ml-auto flex min-w-[160px] flex-1 items-center gap-2 sm:max-w-[240px]">
              <span className="font-sans tnum text-[11px] text-text-secondary">Brush</span>
              <div className="w-full">
                <Slider
                  value={brushSize}
                  min={6}
                  max={140}
                  step={2}
                  onChange={(next) => setBrushSize(next)}
                  ariaLabel="Brush size"
                />
              </div>
              <span className="w-10 text-right font-sans tnum text-[11px] tabular-nums text-white">
                {brushSize}px
              </span>
            </div>
          </div>

          <div className="flex min-h-[340px] max-h-[65vh] items-center justify-center overflow-auto rounded-[8px] border border-architectural-subtle bg-black p-4">
            <div className="relative mx-auto w-fit max-w-full select-none">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 rounded-[6px]"
                style={checkerStyle}
              />
              {refineBg === "poster" && refineBgUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={refineBgUrl}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  className="pointer-events-none absolute inset-0 h-full w-full object-fill opacity-65"
                />
              )}
              {busy === "refine" && !refineReady && (
                <div className="relative z-10 flex min-h-60 items-center justify-center gap-2 p-10 font-sans tnum text-[11px] text-text-tertiary">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Preparing canvas…
                </div>
              )}
              <canvas
                ref={editCanvasRef}
                onPointerEnter={updateCursorPos}
                onPointerLeave={() => setCursorPos((c) => ({ ...c, visible: false }))}
                onPointerDown={beginStroke}
                onPointerMove={moveStroke}
                onPointerUp={endStroke}
                onPointerCancel={endStroke}
                style={{ display: refineReady ? "block" : "none" }}
                className="relative z-10 cursor-none touch-none"
                aria-label="Overlay pixel editor"
              />
              {cursorPos.visible && refineReady && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute z-30 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.85)]"
                  style={{
                    left: cursorPos.x,
                    top: cursorPos.y,
                    width: `${cursorPos.diameter}px`,
                    height: `${cursorPos.diameter}px`,
                  }}
                >
                  <div
                    className={`absolute inset-0 m-auto h-1 w-1 rounded-full ${
                      refineTool === "erase" ? "bg-red-400" : "bg-cyan-400"
                    }`}
                  />
                </div>
              )}
            </div>
          </div>

          <p className="font-sans tnum text-[10px] leading-relaxed text-text-tertiary">
            {refineTool === "erase"
              ? "Paint over background remnants to dissolve them."
              : "Paint over clipped letter edges to bring the original extraction back."}{" "}
            {zoom !== 1 && `Zoom ${zoom}×. `}
            {refineDims ? `Canvas ${refineDims.w}×${refineDims.h}px. ` : ""}
            {refineDirty ? "Unsaved edits." : "Pristine."}
          </p>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={resetRefineCanvas}
              disabled={!refineReady}
              className="rounded-[8px] border border-architectural-subtle px-4 py-2.5 text-xs font-medium text-text-secondary transition-colors hover:text-white disabled:opacity-50"
            >
              Reset canvas
            </button>
            <button
              type="button"
              disabled={!refineReady || !refineDirty || busy === "save"}
              onClick={() => void handleSaveRefined()}
              className="sr-focusable flex h-10 flex-1 items-center justify-center gap-2 rounded-[8px] bg-white px-4 font-sans text-xs font-semibold text-black transition-colors hover:bg-[#E8E8E8] disabled:opacity-40"
            >
              {busy === "save" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save refined overlay
            </button>
          </div>
        </div>
      )}

      {/* TAB 4: CARD PLACEMENT & SNAPPING */}
      {tab === "place" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {renderSlider(
              "Overlay size",
              displayScale,
              0.4,
              1,
              0.01,
              setDisplayScale,
              (v) => `${Math.round(v * 100)}%`
            )}
            {renderSlider(
              "Overlay width",
              effPlacement.w,
              10,
              100,
              0.5,
              (v) => setDisplayW(v),
              (v) => `${Math.round(v)}%`
            )}
            {renderSlider(
              "Rotation",
              displayRot ?? 0,
              -45,
              45,
              1,
              (v) => setDisplayRot(v === 0 ? null : v),
              (v) => `${v > 0 ? `+${v}` : v}°`
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-sans tnum text-[11px] text-text-secondary">
              Drag the logo directly on the card preview to place it ·{" "}
              {`left ${Math.round(effPlacement.x)}% · bottom ${Math.round(effPlacement.y)}%`}
              {displayRot != null && ` · rot ${displayRot > 0 ? `+${displayRot}` : displayRot}°`}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSnapping((s) => !s)}
                aria-pressed={snapping}
                title={snapping ? "Magnetic snapping enabled (hold Alt to bypass)" : "Magnetic snapping disabled"}
                className={`flex items-center gap-1.5 rounded-[8px] px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  snapping
                    ? "border border-cyan-500/40 bg-cyan-500/20 text-cyan-300"
                    : "border border-architectural-subtle text-text-tertiary hover:text-white"
                }`}
              >
                <Magnet className="h-3 w-3" />
                <span>Snap {snapping ? "On" : "Off"}</span>
              </button>
              {(displayX != null || displayY != null || displayW != null || displayRot != null) && (
                <button
                  type="button"
                  onClick={() => {
                    setDisplayX(null);
                    setDisplayY(null);
                    setDisplayW(null);
                    setDisplayRot(null);
                  }}
                  className="font-sans tnum text-[11px] text-text-secondary underline-offset-2 hover:text-white hover:underline"
                >
                  Reset position
                </button>
              )}
            </div>
          </div>

          {(currentUrl || posterUrl || previewUrl) && (
            <div
              ref={previewBoxRef}
              className="relative mx-auto aspect-video w-full max-w-lg touch-none overflow-hidden rounded-[12px] bg-black shadow-lg"
            >
              {posterUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={posterUrl}
                  alt=""
                  className="absolute inset-0 h-full w-full object-cover"
                />
              )}

              {/* Bottom card scrim: faithful match of live cards */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-[45%] scrim-card-bottom"
              />

              {/* Snapping guide lines */}
              {activeSnapGuides.xPercent != null && (
                <div
                  className="pointer-events-none absolute top-0 bottom-0 z-20 border-l border-cyan-400 border-dashed shadow-[0_0_8px_rgba(34,211,238,0.8)]"
                  style={{ left: `${activeSnapGuides.xPercent}%` }}
                />
              )}
              {activeSnapGuides.yPercent != null && (
                <div
                  className="pointer-events-none absolute left-0 right-0 z-20 border-t border-cyan-400 border-dashed shadow-[0_0_8px_rgba(34,211,238,0.8)]"
                  style={{ bottom: `${activeSnapGuides.yPercent}%` }}
                />
              )}
              {activeSnapGuides.label && (
                <div className="pointer-events-none absolute top-2 right-2 z-30 rounded-[6px] border border-cyan-500/40 bg-cyan-950/80 px-2 py-0.5 font-sans tnum text-[10px] font-medium text-cyan-300 backdrop-blur-sm shadow-sm">
                  {activeSnapGuides.label}
                </div>
              )}

              {(previewUrl || currentUrl) && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  ref={overlayImgRef}
                  src={previewUrl || currentUrl || ""}
                  alt={`${assetTitle} title treatment`}
                  draggable={false}
                  onPointerDown={beginOverlayDrag}
                  onPointerMove={moveOverlayDrag}
                  onPointerUp={endOverlayDrag}
                  onPointerCancel={endOverlayDrag}
                  className="absolute z-10 origin-bottom cursor-move touch-none drop-shadow-xl"
                  style={{
                    left: `${effPlacement.x}%`,
                    bottom: `${effPlacement.y}%`,
                    width: `${effPlacement.w}%`,
                    transform: [
                      displayScale !== 1 ? `scale(${displayScale})` : null,
                      (displayRot ?? 0) !== 0 ? `rotate(${displayRot}deg)` : null,
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined,
                    transformOrigin: "bottom center",
                  }}
                />
              )}
            </div>
          )}

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              disabled={busy === "apply" || !placementDirty}
              onClick={() => void handleApplyPlacement()}
              title={placementDirty ? "Apply current placement" : "Matches saved placement"}
              className={`sr-focusable flex h-10 flex-1 items-center justify-center gap-2 rounded-[8px] font-sans text-xs font-semibold transition-all ${
                placementDirty
                  ? "bg-white text-black hover:bg-[#E8E8E8]"
                  : "border border-architectural-subtle text-text-secondary opacity-60"
              }`}
            >
              {busy === "apply" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : applyOk && !placementDirty ? (
                <Check className="h-3.5 w-3.5" />
              ) : null}
              {applyOk && !placementDirty ? "Placement Applied" : "Apply Placement"}
            </button>
            {currentUrl && (
              <button
                type="button"
                onClick={() => {
                  setRefineReady(false);
                  setTab("refine");
                }}
                className="flex h-10 items-center justify-center gap-1.5 rounded-[8px] border border-architectural-subtle px-4 text-xs font-medium text-white hover:border-[#333]"
              >
                <Brush className="h-3.5 w-3.5" />
                Refine pixels
              </button>
            )}
          </div>
        </div>
      )}

      {/* SOURCE POSTER SETTINGS (Always visible, clean integrated section) */}
      <div className="rounded-[10px] border border-white/5 bg-black/40 p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            {storedSourceUrl || posterUrl ? (
              <div className="relative h-14 w-10 shrink-0 overflow-hidden rounded-[6px] border border-white/10 bg-black">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={storedSourceUrl || posterUrl || ""}
                  alt="Source poster"
                  className="h-full w-full object-cover"
                />
              </div>
            ) : (
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[6px] border border-white/10 bg-white/5 text-text-tertiary">
                <Layers className="h-5 w-5" />
              </div>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-sans text-xs font-semibold text-white">Source Poster Settings</span>
                <span className="rounded bg-white/5 px-1.5 py-0.5 font-sans tnum text-[10px] text-text-secondary">
                  Extractor Base
                </span>
              </div>
              <p className="mt-0.5 text-[11px] leading-relaxed text-text-secondary">
                Vertical poster used by the title extractor. Swapping this updates the studio’s workspace artwork without altering the active title overlay.
              </p>
            </div>
          </div>

          <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
            <input
              ref={sourceInputRef}
              type="file"
              accept="image/*"
              onChange={(e) => void handleReplaceSource(e.target.files?.[0] ?? null)}
              className="hidden"
            />
            <button
              type="button"
              disabled={busy === "source"}
              onClick={() => sourceInputRef.current?.click()}
              className="flex h-8 items-center gap-1.5 rounded-[7px] border border-architectural-subtle px-3 text-xs font-medium text-white transition-colors hover:border-[#333] hover:bg-white/5 disabled:opacity-50"
            >
              {busy === "source" ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Upload className="h-3 w-3" />
              )}
              Replace Source Poster
            </button>

            <label
              className="flex cursor-pointer items-center gap-1.5 text-[11px] text-text-tertiary hover:text-text-secondary"
              title="When checked, also overwrites the movie's main cover poster across the Watchlist, History, Processing modal, and Convex."
            >
              <input
                type="checkbox"
                checked={replaceAsPoster}
                onChange={(e) => setReplaceAsPoster(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-white"
              />
              <span>Also promote to movie cover across the app</span>
              <span className="rounded bg-white/5 px-1 py-0.5 text-[9px] text-text-tertiary">
                Default OFF
              </span>
            </label>
          </div>
        </div>
      </div>

      <ConfirmationModal
        isOpen={showDeleteConfirm}
        title="Remove title treatment overlay?"
        description={`Remove the custom title art overlay for "${assetTitle}"? The movie card will revert to default text typography.`}
        details={`Asset ID: ${assetId}`}
        confirmLabel="Remove Overlay"
        variant="danger"
        isLoading={busy === "remove"}
        onConfirm={() => void executeRemove()}
        onCancel={() => setShowDeleteConfirm(false)}
      />

      <ConfirmationModal
        isOpen={showReplaceConfirm}
        title="Replace active title art across app?"
        description={`Are you sure you want to replace the current custom title art for "${assetTitle}"? This will immediately overwrite the title treatment everywhere across the application (Movie Hero, Cards, Watchlist, Player, and Convex).`}
        details={
          directFile
            ? `Replacement file: ${directFile.name}${
                directRemoveBg ? " · Background Keyed" : ""
              }${
                directImgDims ? ` (${directImgDims.w} × ${directImgDims.h} px)` : ""
              }`
            : undefined
        }
        confirmLabel="Replace Title Art"
        variant="warning"
        isLoading={busy === "save"}
        onConfirm={() => void handleDirectSave()}
        onCancel={() => setShowReplaceConfirm(false)}
      />
    </div>
  );
}
