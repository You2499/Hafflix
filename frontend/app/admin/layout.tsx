import { Suspense } from "react";
import { AdminTopBar } from "@/components/navigation/AdminTopBar";

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-[#0F0F0F] font-sans text-white">
      <Suspense fallback={<div className="h-16 w-full bg-[#0F0F0F]" />}>
        <AdminTopBar />
      </Suspense>
      {children}
    </div>
  );
}
