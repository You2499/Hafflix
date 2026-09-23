"use client";

import { useState } from "react";

export function UploadPanel() {
  const [title, setTitle] = useState("");
  const [video, setVideo] = useState<File | null>(null);
  const [subtitle, setSubtitle] = useState<File | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const submit = async () => {
    if (!title.trim() || !video) return setStatus("Choose a title and video first.");
    const form = new FormData();
    form.set("title", title.trim());
    form.set("video", video);
    if (subtitle) form.set("subtitle", subtitle);
    setStatus("Uploading source…");
    const response = await fetch("/api/v3/ingest", { method: "POST", body: form });
    if (!response.ok) return setStatus("Upload failed.");
    const result = (await response.json()) as { job_id: string };
    setStatus(`Job ${result.job_id} queued. The title is not playable until processing and QC finish.`);
  };

  return (
    <div className="rounded-xl border border-white/10 bg-zinc-950 p-6">
      <label className="block text-sm text-zinc-400">Title<input value={title} onChange={(event) => setTitle(event.target.value)} className="mt-2 block w-full rounded-lg border border-white/10 bg-black px-4 py-3 text-white outline-none focus:border-white/30" placeholder="Film Title (e.g. Project Hail Mary)" /></label>
      <label className="mt-6 block text-sm text-zinc-400">Video<input type="file" accept="video/*" onChange={(event) => setVideo(event.target.files?.[0] ?? null)} className="mt-2 block w-full rounded-lg border border-white/10 bg-black px-4 py-3 text-sm text-zinc-300" /></label>
      <label className="mt-6 block text-sm text-zinc-400">Subtitle (optional)<input type="file" accept=".vtt,.srt" onChange={(event) => setSubtitle(event.target.files?.[0] ?? null)} className="mt-2 block w-full rounded-lg border border-white/10 bg-black px-4 py-3 text-sm text-zinc-300" /></label>
      <button type="button" onClick={() => void submit()} className="mt-8 rounded-lg bg-white px-5 py-3 font-semibold text-black transition hover:bg-zinc-200">Start processing</button>
      {status && <p className="mt-4 text-sm text-zinc-500" role="status">{status}</p>}
    </div>
  );
}
