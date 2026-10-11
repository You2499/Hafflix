"use client";

import React, { useMemo, useState } from "react";
import { Check, Flag, Plus, Radio, RotateCcw, X } from "lucide-react";
import { useQuery, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAuth } from "@/components/auth/AuthProvider";
import { friendlyAuthError } from "@/components/auth";
import { Dropdown } from "@/components/primitives/Dropdown";
import { SkeletonTable } from "@/components/primitives/Skeleton";

/** Custom switch — button + sliding knob, never an <input type="checkbox">. */
function FlagToggle({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`sr-focusable relative h-6 w-11 shrink-0 rounded-full border transition-colors duration-150 ease-out disabled:cursor-wait disabled:opacity-50 ${
        checked ? "border-[#33D17A]/50 bg-[#33D17A]/25" : "border-[#333333] bg-[#222222]"
      }`}
    >
      <span
        aria-hidden="true"
        className={`absolute top-1/2 h-5 w-5 -translate-y-1/2 rounded-full shadow transition-all duration-150 ease-out ${
          checked ? "left-[22px] bg-[#33D17A]" : "left-[2px] bg-[#888888]"
        }`}
      />
    </button>
  );
}

/** Custom segmented scope picker — buttons, never radio inputs. */
function ScopeSegmented({
  value,
  onChange,
}: {
  value: "all" | "profile";
  onChange: (v: "all" | "profile") => void;
}) {
  const opts = [
    { v: "all" as const, label: "All profiles" },
    { v: "profile" as const, label: "Specific profile" },
  ];
  return (
    <div
      role="tablist"
      aria-label="Override scope"
      className="inline-flex items-center gap-0.5 rounded-[10px] border border-[#2A2A2A] bg-[#101010] p-1"
    >
      {opts.map((o) => {
        const active = value === o.v;
        return (
          <button
            key={o.v}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(o.v)}
            className={`rounded-[7px] px-3 py-1.5 font-sans text-xs transition-colors duration-150 ease-out ${
              active ? "bg-white/10 font-semibold text-white" : "font-medium text-[#A3A3A3] hover:text-white"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function LivePill({ on }: { on: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-[4px] px-2 py-0.5 font-sans text-[11px] font-semibold uppercase ${
        on ? "bg-[#33D17A]/10 text-[#33D17A]" : "bg-[#222222] text-[#888888]"
      }`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {on ? "On" : "Off"}
    </span>
  );
}

export function FlagsManager() {
  const { token } = useAuth();
  const flags = useQuery(api.featureFlags.list, token ? { authToken: token } : "skip");
  const directory = useQuery(api.adminUsers.adminList, token ? { authToken: token } : "skip");

  const setGlobalMutation = useMutation(api.featureFlags.setGlobal);
  const setOverrideMutation = useMutation(api.featureFlags.setOverride);
  const clearOverrideMutation = useMutation(api.featureFlags.clearOverride);

  const [scopeByFlag, setScopeByFlag] = useState<Record<string, "all" | "profile">>({});
  const [profileByFlag, setProfileByFlag] = useState<Record<string, string>>({});
  const [wantedByFlag, setWantedByFlag] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const profiles = useMemo(() => {
    if (!directory) return [];
    return directory.map((u) => ({
      value: String(u._id),
      label: u.username,
      hint: u.active ? u.role : `${u.role} · disabled`,
    }));
  }, [directory]);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    setStatus(null);
    try {
      await fn();
      setStatus({ type: "success", text: "Saved — live on every watching screen now." });
    } catch (e) {
      setStatus({ type: "error", text: friendlyAuthError(e, "Failed to save flag") });
    } finally {
      setBusy(null);
    }
  };

  const liveCount = flags?.filter((f) => f.enabled).length ?? 0;

  return (
    <div className="space-y-6">
      {/* Hero: realtime note + global counts */}
      <div className="rounded-[14px] border border-[#222222] bg-[#161616] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-[10px] border border-[#2C2C2C] bg-[#1E1E1E]">
              <Flag className="h-4 w-4 text-white" aria-hidden="true" />
            </span>
            <div>
              <p className="font-sans text-[14px] font-semibold text-white">
                {flags ? `${liveCount} of ${flags.length} on for everyone` : "Feature flags"}
              </p>
              <p className="mt-0.5 flex items-center gap-1.5 font-sans text-xs text-[#A8A8A8]">
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#33D17A] opacity-60" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-[#33D17A]" />
                </span>
                Realtime via Convex — toggles land mid-playback, no refresh.
              </p>
            </div>
          </div>
          <Radio className="h-4 w-4 text-[#555555]" aria-hidden="true" />
        </div>
      </div>

      {status && (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 rounded-[12px] border px-4 py-2.5 font-sans text-[13px] ${
            status.type === "success"
              ? "border-[#33D17A]/30 bg-[#33D17A]/10 text-[#7DE3A5]"
              : "border-[#FF5C5C]/30 bg-[#FF5C5C]/10 text-[#FF8A8A]"
          }`}
        >
          <span>{status.text}</span>
          <button
            type="button"
            aria-label="Dismiss message"
            onClick={() => setStatus(null)}
            className="rounded-[6px] p-1 text-current opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {!flags ? (
        <SkeletonTable rows={2} />
      ) : (
        flags.map((flag) => {
          const scope = scopeByFlag[flag.key] ?? "all";
          const pickedProfile = profileByFlag[flag.key] ?? "";
          const wanted = wantedByFlag[flag.key] ?? !flag.enabled;
          return (
            <FlagCard
              key={flag.key}
              flag={flag}
              scope={scope}
              pickedProfile={pickedProfile}
              wanted={wanted}
              profiles={profiles}
              busy={busy}
              token={token}
              onScope={(v) => setScopeByFlag((s) => ({ ...s, [flag.key]: v }))}
              onProfile={(v) => setProfileByFlag((s) => ({ ...s, [flag.key]: v }))}
              onWanted={(v) => setWantedByFlag((s) => ({ ...s, [flag.key]: v }))}
              onGlobal={(next) =>
                run(`global:${flag.key}`, () =>
                  setGlobalMutation({ authToken: token ?? "", key: flag.key, enabled: next }),
                )
              }
              onApplyOverride={() =>
                run(`override:${flag.key}:${pickedProfile}`, () =>
                  setOverrideMutation({
                    authToken: token ?? "",
                    key: flag.key,
                    userId: pickedProfile,
                    enabled: wanted,
                  }),
                )
              }
              onFlipOverride={(userId, next) =>
                run(`override:${flag.key}:${userId}`, () =>
                  setOverrideMutation({ authToken: token ?? "", key: flag.key, userId, enabled: next }),
                )
              }
              onClearOverride={(userId) =>
                run(`clear:${flag.key}:${userId}`, () =>
                  clearOverrideMutation({ authToken: token ?? "", key: flag.key, userId }),
                )
              }
            />
          );
        })
      )}
    </div>
  );
}

function FlagCard({
  flag,
  scope,
  pickedProfile,
  wanted,
  profiles,
  busy,
  token,
  onScope,
  onProfile,
  onWanted,
  onGlobal,
  onApplyOverride,
  onFlipOverride,
  onClearOverride,
}: {
  flag: {
    key: string;
    name: string;
    description: string;
    enabled: boolean;
    overrideCount: number;
  };
  scope: "all" | "profile";
  pickedProfile: string;
  wanted: boolean;
  profiles: { value: string; label: string; hint?: string }[];
  busy: string | null;
  token: string | null;
  onScope: (v: "all" | "profile") => void;
  onProfile: (v: string) => void;
  onWanted: (v: boolean) => void;
  onGlobal: (next: boolean) => void;
  onApplyOverride: () => void;
  onFlipOverride: (userId: string, next: boolean) => void;
  onClearOverride: (userId: string) => void;
}) {
  const label = (v: boolean) => (v ? "on" : "off");
  const overrides = useQuery(
    api.featureFlags.overrides,
    token ? { authToken: token, flagKey: flag.key } : "skip",
  );

  return (
    <section
      aria-label={flag.name}
      className="rounded-[14px] border border-[#222222] bg-[#161616] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-sans text-[15px] font-semibold text-white">{flag.name}</h2>
            <LivePill on={flag.enabled} />
            {flag.overrideCount > 0 && (
              <span className="rounded-[4px] bg-[#222222] px-2 py-0.5 font-sans text-[11px] font-medium text-[#A8A8A8]">
                {flag.overrideCount} profile override{flag.overrideCount === 1 ? "" : "s"}
              </span>
            )}
          </div>
          <p className="mt-1 font-mono text-[11px] text-[#666666]">{flag.key}</p>
          <p className="mt-1.5 max-w-[72ch] font-sans text-[13px] leading-relaxed text-[#A8A8A8]">
            {flag.description}
          </p>
        </div>
      </div>

      {/* Global default */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[#2A2A2A] bg-[#101010] px-4 py-3">
        <div>
          <p className="font-sans text-[13px] font-semibold text-white">Everyone (global default)</p>
          <p className="mt-0.5 font-sans text-xs text-[#888888]">
            Applies to every profile without a specific override below.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <span className="font-sans text-xs text-[#A8A8A8]">{label(flag.enabled)} for everyone</span>
          <FlagToggle
            checked={flag.enabled}
            ariaLabel={`${flag.name} for all profiles`}
            disabled={busy === `global:${flag.key}`}
            onChange={onGlobal}
          />
        </div>
      </div>

      {/* Scope + override composer */}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <ScopeSegmented value={scope} onChange={onScope} />
        {scope === "profile" && (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
            <div className="min-w-[200px] flex-1">
              <Dropdown
                value={pickedProfile}
                options={profiles}
                onChange={onProfile}
                ariaLabel="Profile for override"
                placeholder="Pick a profile…"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="font-sans text-xs text-[#A8A8A8]">Turn {label(wanted)}</span>
              <FlagToggle checked={wanted} ariaLabel="Override value" onChange={onWanted} />
            </div>
            <button
              type="button"
              disabled={!pickedProfile || busy === `override:${flag.key}:${pickedProfile}`}
              onClick={onApplyOverride}
              className="sr-focusable flex h-10 items-center gap-1.5 rounded-[12px] border border-[#333333] bg-[#1E1E1E] px-4 font-sans text-[13px] font-semibold text-white transition-colors duration-150 ease-out hover:border-[#555555] hover:bg-[#262626] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {busy === `override:${flag.key}:${pickedProfile}` ? (
                <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
              ) : (
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Apply live
            </button>
          </div>
        )}
      </div>

      {/* Override rows */}
      <div className="mt-3">
        {overrides === undefined ? (
          <div className="animate-pulse space-y-2" aria-label="Loading overrides">
            {[0, 1].map((i) => (
              <div key={i} className="h-12 rounded-[10px] bg-[#1C1C1C]" />
            ))}
          </div>
        ) : overrides.length === 0 ? (
          <p className="rounded-[10px] border border-dashed border-[#2C2C2C] px-4 py-3 text-center font-sans text-xs text-[#777777]">
            No per-profile overrides — everyone inherits the global ({label(flag.enabled)}).
          </p>
        ) : (
          <ul className="space-y-2">
            {overrides.map((o) => {
              const rowBusy = busy === `override:${flag.key}:${o.userId}` || busy === `clear:${flag.key}:${o.userId}`;
              return (
                <li
                  key={String(o._id)}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[#2A2A2A] bg-[#101010] px-4 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 shrink-0 rounded-full ${o.enabled ? "bg-[#33D17A]" : "bg-[#555555]"}`}
                    />
                    <span className="truncate font-sans text-[13px] font-medium text-white">
                      {o.username ?? "Unknown profile"}
                    </span>
                    <span className="hidden font-mono text-[11px] text-[#666666] sm:inline">
                      {o.userId.slice(0, 8)}…
                    </span>
                    <LivePill on={o.enabled} />
                  </div>
                  <div className="flex items-center gap-2">
                    <FlagToggle
                      checked={o.enabled}
                      ariaLabel={`Override for ${o.username ?? o.userId}`}
                      disabled={rowBusy}
                      onChange={(next) => onFlipOverride(o.userId, next)}
                    />
                    <button
                      type="button"
                      disabled={rowBusy}
                      onClick={() => onClearOverride(o.userId)}
                      title="Remove override — inherit global"
                      aria-label={`Remove override for ${o.username ?? o.userId}`}
                      className="sr-focusable flex h-7 items-center gap-1 rounded-[8px] border border-[#2C2C2C] bg-[#1A1A1A] px-2 font-sans text-[11px] text-[#A8A8A8] transition-colors duration-150 ease-out hover:border-[#444444] hover:text-white disabled:opacity-40"
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      <span className="hidden sm:inline">Inherit</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <p className="mt-3 flex items-center gap-1.5 font-sans text-[11px] text-[#666666]">
        <Check className="h-3 w-3 text-[#33D17A]" aria-hidden="true" />
        Watching screens subscribe realtime — a viewer mid-playback sees the change with no refresh.
      </p>
    </section>
  );
}
