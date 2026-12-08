import React, { useEffect, useState } from 'react';
import { MessageSquare, Send } from 'lucide-react';
import { apiClient } from '../../api/client';
import type { FeedbackRecord, MineConfig, PublicUser } from '../../engine/types';

interface FeedbackViewProps {
  activeMine: MineConfig;
  currentUser: PublicUser;
}

const CATEGORIES = [
  'Feedback',
  'Bug / Technical Issue',
  'Feature Request',
  'Sensor / IoT Issue',
  'Operational Suggestion',
];

export const FeedbackView: React.FC<FeedbackViewProps> = ({ activeMine, currentUser }) => {
  const isAdmin = ['Super Admin', 'Mine Manager', 'Assistant Manager'].includes(currentUser.role);
  const [items, setItems] = useState<FeedbackRecord[]>([]);
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [draftResponses, setDraftResponses] = useState<Record<string, string>>({});

  const loadFeedback = async () => {
    const res = await apiClient.listFeedback();
    setItems(res.items);
  };

  useEffect(() => {
    loadFeedback();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (description.trim().length < 5) return;
    setSubmitting(true);
    setNotice(null);
    try {
      await apiClient.submitFeedback({
        mineId: activeMine.id,
        mineName: activeMine.name,
        category,
        description: description.trim(),
      });
      setDescription('');
      setNotice('Submission logged and routed to mine administration.');
      await loadFeedback();
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateStatus = async (item: FeedbackRecord, status: FeedbackRecord['status']) => {
    const adminResponse = draftResponses[item.id] ?? item.admin_response ?? '';
    await apiClient.updateFeedback(item.id, { status, adminResponse });
    await loadFeedback();
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="font-display text-lg font-semibold text-white">
          Operational Feedback &amp; Issue Reporting
        </h2>
        <p className="text-xs text-slate-400">
          Report hardware sensor faults, operational suggestions, or software issues directly to mine management.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <form
          onSubmit={handleSubmit}
          className="rounded-lg border border-[#263040] bg-[#12171F] p-5 space-y-3.5 text-xs h-fit"
        >
          <div className="flex items-center gap-2 border-b border-[#263040] pb-2.5">
            <MessageSquare className="h-4 w-4 text-amber-400" />
            <h3 className="font-display text-sm font-semibold text-white">Submit Report</h3>
          </div>

          <div className="rounded border border-[#263040] bg-[#0A0D12] p-2.5 text-[11px] text-slate-400 space-y-1">
            <div>
              Submitted By: <span className="text-white font-medium">{currentUser.fullName}</span> ({currentUser.designation})
            </div>
            <div>
              Mine Context: <span className="text-amber-300">{activeMine.name}</span>
            </div>
          </div>

          <div>
            <label className="block text-[11px] uppercase tracking-wider text-slate-400 mb-1">Category</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full rounded border border-[#263040] bg-[#0A0D12] px-3 py-2 text-white"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] uppercase tracking-wider text-slate-400 mb-1">
              Description
            </label>
            <textarea
              required
              minLength={5}
              rows={4}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe the field observation, IoT sensor issue, or requested improvement..."
              className="w-full rounded border border-[#263040] bg-[#0A0D12] px-3 py-2 text-white placeholder-slate-600 focus:border-amber-500 focus:outline-none"
            />
          </div>

          {notice && <div className="text-emerald-400 text-[11px]">{notice}</div>}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 rounded-md bg-amber-500 py-2 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            {submitting ? 'Submitting...' : 'Submit Feedback'}
          </button>
        </form>

        <div className="lg:col-span-2 rounded-lg border border-[#263040] bg-[#12171F] overflow-hidden">
          <div className="border-b border-[#263040] px-4 py-3 flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold text-white">
              {isAdmin ? 'All Submitted Feedback & Issues' : 'My Submissions'}
            </h3>
            <span className="font-mono text-[11px] text-slate-400">{items.length} entries</span>
          </div>

          {items.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No feedback or issue reports submitted yet.
            </div>
          ) : (
            <div className="divide-y divide-[#1E2633]">
              {items.map((item) => (
                <div key={item.id} className="p-4 text-xs space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-semibold text-amber-400">{item.category}</span>
                      <span className="text-slate-600">·</span>
                      <span className="text-slate-300">{item.user_email}</span>
                      <span className="text-slate-500">({item.designation})</span>
                    </div>
                    <span
                      className={`font-mono text-[11px] font-medium ${
                        item.status === 'Resolved'
                          ? 'text-emerald-400'
                          : item.status === 'Under Review'
                          ? 'text-sky-400'
                          : 'text-amber-300'
                      }`}
                    >
                      {item.status}
                    </span>
                  </div>

                  <p className="text-slate-200 leading-relaxed">{item.description}</p>
                  <div className="text-[10px] font-mono text-slate-500">
                    {item.mine_name} · {new Date(item.created_at).toLocaleString()}
                  </div>

                  {item.admin_response && !isAdmin && (
                    <div className="rounded border border-[#263040] bg-[#0A0D12] p-2.5 text-slate-300">
                      <span className="text-amber-400 font-medium">Admin Response:</span> {item.admin_response}
                    </div>
                  )}

                  {isAdmin && (
                    <div className="pt-2 border-t border-[#1E2633] flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={draftResponses[item.id] ?? item.admin_response ?? ''}
                        onChange={(e) =>
                          setDraftResponses((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        placeholder="Add admin response..."
                        className="flex-1 min-w-[200px] rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1 text-white"
                      />
                      {(['Pending', 'Under Review', 'Resolved'] as const).map((st) => (
                        <button
                          key={st}
                          onClick={() => handleUpdateStatus(item, st)}
                          className={`rounded px-2.5 py-1 text-[11px] font-medium ${
                            item.status === st
                              ? 'bg-amber-500 text-slate-950 font-semibold'
                              : 'border border-[#263040] bg-[#19202B] text-slate-300 hover:text-white'
                          }`}
                        >
                          {st}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
