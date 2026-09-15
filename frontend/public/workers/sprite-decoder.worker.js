// frontend/public/workers/sprite-decoder.worker.js

/**
 * Off-thread Web Worker for decoding WebP sprite sheets using createImageBitmap.
 * Prevents main-thread micro-stutters during rapid timeline hovering and seeking.
 */
self.onmessage = async (e) => {
  const { url, id } = e.data;
  try {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to fetch sprite sheet: ${response.statusText}`);
    }
    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob);

    // Transfer ImageBitmap to main thread with zero copy
    self.postMessage({ id, status: "success", bitmap }, [bitmap]);
  } catch (error) {
    self.postMessage({ id, status: "error", error: error.message });
  }
};
