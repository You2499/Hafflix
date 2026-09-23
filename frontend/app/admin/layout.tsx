import { Suspense } from "react";
import { AdminTopBar } from "@/components/navigation/AdminTopBar";

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-obsidian text-white">
      <Suspense fallback={<div className="h-14 w-full border-b border-architectural-subtle bg-surface" />}>
        <AdminTopBar />
      </Suspense>
      {children}
    </div>
  );
}
