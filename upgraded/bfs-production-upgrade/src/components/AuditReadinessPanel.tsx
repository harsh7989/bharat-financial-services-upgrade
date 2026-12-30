import { CheckCircle2, Clock } from 'lucide-react';
import { StatusText } from './StatusText';
import type { AuditItem } from '../types/bfs';

interface AuditReadinessPanelProps {
  items: AuditItem[];
  envStatus: Array<{ key: string; configured: boolean; scope: string }>;
}

export function AuditReadinessPanel({ items, envStatus }: AuditReadinessPanelProps) {
  const fixedCount = items.filter(i => i.status === 'Fixed' || i.status === 'Verified').length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[26px] font-bold tracking-[-0.02em] text-[#0F172A]">Security audit & production readiness</h1>
        <p className="mt-1 text-[14px] text-[#64748B]">
          Independent review of the GitHub build{' '}
          <code className="font-mono text-[12.5px] text-[#334155]">feature/loan-televerification-form</code> ·{' '}
          <span className="font-mono font-semibold text-[#15803D]">{fixedCount}/{items.length}</span> safeguards verified or fixed in code.
        </p>
      </div>

      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E2E8F0]">
          <h2 className="text-[16px] font-semibold text-[#0F172A]">Audited findings & remediations</h2>
        </div>
        <div className="divide-y divide-[#E2E8F0]">
          {items.map(item => (
            <div key={item.id} className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              <div className="lg:col-span-4">
                <p className="text-[14px] font-semibold text-[#0F172A]">{item.area}</p>
                <p className="mt-0.5 font-mono text-[11.5px] text-[#64748B] break-words">{item.file}</p>
                <div className="mt-2 flex items-center gap-3 text-[12px]">
                  <span className="font-medium text-[#475569]">Severity: {item.severity}</span>
                  <span aria-hidden="true">·</span>
                  <StatusText value={item.status} />
                </div>
              </div>
              <div className="lg:col-span-8 text-[13px] space-y-1">
                <p className="text-[#334155]"><strong>Finding:</strong> {item.summary}</p>
                <p className="text-[#475569]"><strong>Resolution:</strong> {item.remediation}</p>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="bg-white border border-[#E2E8F0] rounded-xl p-6">
        <h2 className="text-[16px] font-semibold text-[#0F172A] mb-4">External environment configuration status</h2>
        <div className="divide-y divide-[#E2E8F0]">
          {envStatus.map(env => (
            <div key={env.key} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[13px]">
              <div>
                <p className="font-mono font-medium text-[#0F172A]">{env.key}</p>
                <p className="text-[12px] text-[#64748B]">{env.scope}</p>
              </div>
              {env.configured ? (
                <span className="inline-flex items-center gap-1.5 font-medium text-[#15803D]">
                  <CheckCircle2 size={15} /> Configured
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 font-medium text-[#B45309]">
                  <Clock size={15} /> Set in Netlify Secrets for live deploy
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
