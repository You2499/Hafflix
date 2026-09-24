import { Suspense } from "react";
import { AdminManagement } from "@/components/admin/AdminManagement";

export default function AdminPage() {
  return (
    <main className="min-h-screen bg-[#0F0F0F] px-5 py-6 font-sans text-white lg:px-6">
      <div className="mx-auto max-w-[1280px]">
        <Suspense
          fallback={
            <div className="flex min-h-[400px] items-center justify-center rounded-xl border border-[#222222] bg-[#181818] font-sans text-xs text-[#888888]">
              Loading admin…
            </div>
          }
        >
          <AdminManagement />
        </Suspense>
      </div>
    </main>
  );
}
