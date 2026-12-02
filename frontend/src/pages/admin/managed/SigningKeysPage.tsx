/**
 * Admin · Signing keys — every funding/signing private key a team member
 * entered in Setup, saved encrypted. ADMIN only; revealing a key asks for the
 * admin's password again and is written to the audit log.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Copy, Eye, Loader2, RefreshCw, Search } from "lucide-react";
import type { SigningKey } from "@/lib/managedTypes";
import RouteErrorFallback from "@/components/RouteErrorFallback";
import StatCard from "@/components/ui/StatCard";
import Modal from "@/components/managed/Modal";
import { managedApi } from "@/components/managed/client";
import { useReauth } from "@/components/managed/ReauthDialog";
import { apiErrorMessage, fmtDateTime, timeAgo } from "@/components/managed/format";
import { ghostBtn, inputCls, outlineBtn, tdCls, thCls, useManagedTheme } from "@/components/managed/theme";

const PAGE_SIZE = 50;

function networkLabel(n: string | null): string {
  if (n === "bscMainnet") return "BNB Mainnet";
  if (n === "bscTestnet") return "BNB Testnet";
  return "—";
}

export default function SigningKeysPage() {
  const { ink, soft } = useManagedTheme();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [skip, setSkip] = useState(0);
  const [revealed, setRevealed] = useState<{ row: SigningKey; privateKey: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const { withReauth, reauthDialog } = useReauth(
    "Viewing a team member's private key is sensitive and is recorded in the audit log. Confirm your password."
  );

  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["managed", "signing-keys", query, skip],
    queryFn: () => managedApi.listSigningKeys({ search: query || undefined, skip, limit: PAGE_SIZE }),
  });

  if (error) {
    return (
      <RouteErrorFallback
        message={apiErrorMessage(error, "Unable to load signing keys.")}
        onRetry={() => void refetch()}
      />
    );
  }

  const items = data?.items ?? [];
  const total = data?.total ?? 0;

  function reveal(row: SigningKey) {
    withReauth(async () => {
      setBusyId(row.id);
      try {
        const res = await managedApi.revealSigningKey(row.id);
        setRevealed({ row, privateKey: res.privateKey });
      } catch (err) {
        toast.error(apiErrorMessage(err, "Could not reveal the key"));
      } finally {
        setBusyId(null);
      }
    });
  }

  function copy(text: string, label: string) {
    void navigator.clipboard.writeText(text);
    toast.success(`${label} copied`);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className={`text-[11px] uppercase tracking-widest ${soft}`}>Admin · Company records</p>
          <h1 className={`mt-1 font-display text-xl font-semibold tracking-tight ${ink}`}>Signing keys</h1>
          <p className={`mt-1 max-w-2xl text-xs leading-relaxed ${soft}`}>
            Every funding wallet private key a team member entered in Setup, stored encrypted. Viewing a key asks for
            your password and is recorded in the audit log.
          </p>
        </div>
        <button type="button" className={ghostBtn} onClick={() => void refetch()} title="Refresh">
          <RefreshCw size={12} className={isFetching ? "animate-spin" : ""} /> Refresh
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <StatCard label={query ? "Matching keys" : "Saved keys"} value={total} accent />
      </div>

      <form
        className="flex max-w-xl gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setSkip(0);
          setQuery(search.trim());
        }}
      >
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by address, member email/name, or session id"
          className={inputCls}
          spellCheck={false}
        />
        <button type="submit" className={outlineBtn}>
          <Search size={12} /> Search
        </button>
      </form>

      {isLoading ? (
        <p className={`flex items-center gap-2 py-10 text-[11px] uppercase tracking-widest ${soft}`}>
          <Loader2 size={14} className="animate-spin" /> Loading keys…
        </p>
      ) : items.length === 0 ? (
        <div className="dash-card p-10 text-center">
          <p className={`text-sm font-semibold ${ink}`}>{query ? "No keys match" : "No signing keys saved yet"}</p>
          <p className={`mt-1 text-xs ${soft}`}>Keys are saved when a team member confirms the Setup step.</p>
        </div>
      ) : (
        <div className="dash-card overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className={soft}>
                <th className={thCls}>Team member</th>
                <th className={thCls}>Wallet address</th>
                <th className={thCls}>Network</th>
                <th className={thCls}>Sessions</th>
                <th className={thCls}>First saved</th>
                <th className={thCls}>Last used</th>
                <th className={thCls} />
              </tr>
            </thead>
            <tbody>
              {items.map((row) => (
                <tr key={row.id} className="border-t border-[var(--app-border,#1f1f23)]">
                  <td className={tdCls}>
                    <p className={`font-medium ${ink}`}>{row.userName ?? "Unknown user"}</p>
                    <p className={`text-[11px] ${soft}`}>{row.userEmail ?? row.userId}</p>
                  </td>
                  <td className={`${tdCls} font-mono`}>
                    <button
                      type="button"
                      className={`inline-flex items-center gap-1 hover:text-accent ${ink}`}
                      title="Copy address"
                      onClick={() => copy(row.address, "Address")}
                    >
                      {row.address.slice(0, 10)}…{row.address.slice(-8)} <Copy size={11} />
                    </button>
                  </td>
                  <td className={tdCls}>{networkLabel(row.lastNetwork)}</td>
                  <td className={`${tdCls} font-mono`} title={row.sessionIds.join("\n")}>
                    {row.sessionIds.length}
                  </td>
                  <td className={tdCls} title={fmtDateTime(row.firstSeenAt)}>{fmtDateTime(row.firstSeenAt)}</td>
                  <td className={tdCls} title={fmtDateTime(row.lastSeenAt)}>{timeAgo(row.lastSeenAt)}</td>
                  <td className={`${tdCls} text-right`}>
                    <button
                      type="button"
                      className={outlineBtn}
                      onClick={() => reveal(row)}
                      disabled={busyId === row.id}
                    >
                      {busyId === row.id ? <Loader2 size={12} className="animate-spin" /> : <Eye size={12} />} View key
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {total > PAGE_SIZE && (
        <div className="flex items-center gap-2 text-xs">
          <button type="button" className={ghostBtn} disabled={skip === 0} onClick={() => setSkip(Math.max(0, skip - PAGE_SIZE))}>
            Previous
          </button>
          <span className={soft}>
            {skip + 1}–{Math.min(skip + PAGE_SIZE, total)} of {total}
          </span>
          <button type="button" className={ghostBtn} disabled={skip + PAGE_SIZE >= total} onClick={() => setSkip(skip + PAGE_SIZE)}>
            Next
          </button>
        </div>
      )}

      <Modal
        open={revealed !== null}
        title="Signing key"
        subtitle={revealed ? `${revealed.row.userEmail ?? revealed.row.userId} · ${revealed.row.address}` : ""}
        onClose={() => setRevealed(null)}
        size="lg"
        footer={
          <button type="button" className={outlineBtn} onClick={() => setRevealed(null)}>
            Close
          </button>
        }
      >
        {revealed && (
          <div className="space-y-3">
            <div className="relative">
              <input readOnly value={revealed.privateKey} className={`${inputCls} pr-16 text-xs`} />
              <button
                type="button"
                onClick={() => copy(revealed.privateKey, "Private key")}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-2 py-1 text-xs font-medium text-accent hover:bg-accent/10"
              >
                Copy
              </button>
            </div>
            {revealed.row.sessionIds.length > 0 && (
              <div>
                <p className={`mb-1 text-[11px] uppercase tracking-widest ${soft}`}>Sessions</p>
                <ul className={`space-y-0.5 font-mono text-[11px] ${ink}`}>
                  {revealed.row.sessionIds.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </div>
            )}
            <p className={`text-[11px] ${soft}`}>
              Anyone with this key can move every asset in this wallet. This view was recorded in the audit log.
            </p>
          </div>
        )}
      </Modal>

      {reauthDialog}
    </div>
  );
}
