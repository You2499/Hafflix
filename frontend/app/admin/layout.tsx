import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminTopBar } from "@/components/navigation/AdminTopBar";
import { AdminGuard } from "./AdminGuard";

export const metadata: Metadata = {
  title: "Hafflix Admin",
  description: "Hafflix Cinema Administration Dashboard",
};

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <AdminGuard>
      <div className="min-h-screen bg-[#0F0F0F] font-sans text-white hx-allow-select">
        <Suspense fallback={<div className="h-[72px] w-full bg-[#0F0F0F]" />}>
          <AdminTopBar />
        </Suspense>
        {children}
      </div>
    </AdminGuard>
  );
}
