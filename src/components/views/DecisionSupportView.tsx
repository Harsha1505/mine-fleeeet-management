import React from 'react';
import { AlertTriangle, CheckCircle2, Info, ShieldAlert } from 'lucide-react';
import type {
  DecisionRecommendation,
  FleetStateSnapshot,
  SupervisorActionLog,
} from '../../engine/types';
import { PriorityText } from '../shared/StatusText';

interface DecisionSupportViewProps {
  fleetState: FleetStateSnapshot;
  recommendations: DecisionRecommendation[];
  supervisorLog: SupervisorActionLog[];
  onApproveAction: (rec: DecisionRecommendation) => void;
  onAcknowledgeAlert: (rec: DecisionRecommendation) => void;
}

export const DecisionSupportView: React.FC<DecisionSupportViewProps> = ({
  fleetState,
  recommendations,
  supervisorLog,
  onApproveAction,
  onAcknowledgeAlert,
}) => {
  const isDemo = fleetState.mode === 'demonstration';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-white">
            Intelligent Operational Decision Support
          </h2>
          <p className="text-xs text-slate-400">
            Rule-based operational advisory engine detecting crusher congestion, loading queues, excavator starvation, idle equipment, fleet imbalance, payload anomalies, and GPS geofence breaches.
          </p>
        </div>
        <span className="font-mono text-xs text-amber-400">
          {recommendations.length} Active Advisory Alert{recommendations.length === 1 ? '' : 's'}
        </span>
      </div>

      {/* Explicit Advisory & Human-in-the-Loop Governance Banner */}
      <div className="rounded-md border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-slate-200 flex items-start gap-2.5">
        <Info className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
        <div>
          <span className="font-semibold text-amber-300">
            Human-Supervised Advisory Only — No Autonomous Equipment Actuation.
          </span>{' '}
          StrataOps calculates alerts from live application metrics and recommends corrective actions for mine supervisors to review and confirm manually.
          {isDemo && (
            <span className="block mt-1 text-amber-200/90">
              Demonstration Mode Active: Alerts tagged <span className="font-mono font-semibold">[DEMONSTRATION DATA]</span> are computed from the live pit simulation rather than physical ESP32 sensors.
            </span>
          )}
        </div>
      </div>

      {/* Alert Cards */}
      {recommendations.length === 0 ? (
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-10 text-center space-y-2">
          <CheckCircle2 className="h-7 w-7 text-emerald-400 mx-auto" />
          <div className="font-display text-sm font-semibold text-white">
            All Monitored Operational Thresholds Normal
          </div>
          <p className="text-xs text-slate-400">
            No crusher queue bottlenecks, loading-point congestion, excessive idle durations, payload anomalies, or restricted geofence breaches detected.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {recommendations.map((rec) => (
            <div
              key={rec.id}
              className={`rounded-lg border bg-[#12171F] p-4 flex flex-col justify-between gap-3 ${
                rec.priority === 'High'
                  ? 'border-red-500/45'
                  : rec.priority === 'Medium'
                  ? 'border-amber-500/40'
                  : 'border-[#263040]'
              }`}
            >
              <div className="space-y-2.5 text-xs">
                <div className="flex items-start justify-between gap-2 border-b border-[#263040] pb-2.5">
                  <div className="flex items-center gap-2">
                    {rec.priority === 'High' ? (
                      <ShieldAlert className="h-4 w-4 text-red-400 shrink-0" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
                    )}
                    <div>
                      <div className="font-display text-sm font-semibold text-white">{rec.category}</div>
                      <div className="font-mono text-[11px] text-slate-400">
                        Affected: {rec.targetEntity}
                      </div>
                    </div>
                  </div>
                  <div className="text-right">
                    <PriorityText priority={rec.priority} />
                    <div className="mt-0.5 font-mono text-[10px] text-amber-300">
                      {rec.isDemonstration ? '[DEMONSTRATION DATA]' : '[LIVE HARDWARE]'}
                    </div>
                  </div>
                </div>

                <div>
                  <span className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
                    Observation
                  </span>
                  <p className="mt-0.5 text-slate-200 leading-relaxed">{rec.observation}</p>
                </div>

                <div>
                  <span className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
                    Underlying Reason
                  </span>
                  <p className="mt-0.5 text-slate-400 leading-relaxed">{rec.reason}</p>
                </div>

                <div className="rounded border border-[#263040] bg-[#0A0D12] p-2.5">
                  <span className="text-[10px] uppercase tracking-wider text-amber-400 font-semibold">
                    Recommended Supervisor Action (Not Auto-Executed)
                  </span>
                  <p className="mt-0.5 text-slate-200 leading-relaxed">{rec.recommendedAction}</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#263040] pt-3">
                <span className="font-mono text-[10px] text-slate-500">
                  Evaluated {new Date(rec.timestamp).toLocaleTimeString()}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => onAcknowledgeAlert(rec)}
                    className="rounded border border-[#263040] bg-[#19202B] px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:text-white"
                  >
                    Acknowledge
                  </button>
                  {rec.suggestedAction && (
                    <button
                      onClick={() => onApproveAction(rec)}
                      className="rounded bg-amber-500 px-3 py-1.5 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
                    >
                      Approve: {rec.suggestedAction.label}
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Supervisor Decision Log */}
      <div className="rounded-lg border border-[#263040] bg-[#12171F] overflow-hidden">
        <div className="border-b border-[#263040] px-4 py-3 flex items-center justify-between">
          <h3 className="font-display text-sm font-semibold text-white">
            Supervisor Confirmation &amp; Dispatch Audit Log
          </h3>
          <span className="font-mono text-[11px] text-slate-400">{supervisorLog.length} logged</span>
        </div>
        {supervisorLog.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No supervisor confirmations recorded in this session yet.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[240px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#19202B] text-[11px] uppercase text-slate-400 border-b border-[#263040]">
                <tr>
                  <th className="px-4 py-2">Time</th>
                  <th className="px-4 py-2">Category</th>
                  <th className="px-4 py-2">Target</th>
                  <th className="px-4 py-2">Action Taken</th>
                  <th className="px-4 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2633]">
                {supervisorLog.map((entry) => (
                  <tr key={entry.id}>
                    <td className="px-4 py-2 font-mono text-[11px] text-slate-500">
                      {new Date(entry.timestamp).toLocaleTimeString()}
                    </td>
                    <td className="px-4 py-2 text-slate-300">{entry.category}</td>
                    <td className="px-4 py-2 font-mono text-white">{entry.targetEntity}</td>
                    <td className="px-4 py-2 text-slate-300">{entry.actionTaken}</td>
                    <td className="px-4 py-2 text-emerald-400 font-medium">{entry.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
