// frontend/app/admin/page.tsx
"use client";

import React from "react";
import { AdminDashboard } from "@/components/admin/AdminDashboard";

export default function AdminPage() {
  return <AdminDashboard isModal={false} />;
}
