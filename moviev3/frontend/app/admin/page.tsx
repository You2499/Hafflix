import { Suspense } from "react";
import { AdminManagement } from "@/components/admin/AdminManagement";

export default function AdminPage() {
  return (
    <main className="min-h-screen bg-obsidian px-4 py-8 text-white sm:px-6 md:py-12 lg:px-10">
      <div className="mx-auto max-w-[1440px]">
        <div className="border-b border-architectural-subtle pb-6">
          <div className="flex items-center gap-2">
            <span className="badge-active rounded px-1.5 py-0.2 font-mono text-[10px] font-semibold uppercase tracking-wider">
              Operations
            </span>
            <span className="font-mono text-xs text-text-tertiary">
              Pipeline Console
            </span>
          </div>
          <h1 className="mt-2 text-2xl sm:text-3xl font-semibold tracking-display text-white">
            Ingestion & Hardware Transcoding Console
          </h1>
          <p className="mt-1.5 max-w-3xl text-xs sm:text-sm text-text-secondary">
            Ingest master films, monitor Apple Silicon M2 VideoToolbox transcode passes, inspect 21-stage telemetry, and manage library storage leases.
          </p>
        </div>

        <div className="mt-8">
          <Suspense
            fallback={
              <div className="card-architectural flex min-h-[400px] items-center justify-center font-mono text-xs text-text-tertiary">
                Calibrating operations console…
              </div>
            }
          >
            <AdminManagement />
          </Suspense>
        </div>
      </div>
    </main>
  );
}
