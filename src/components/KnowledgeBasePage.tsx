import React, { useEffect, useState } from 'react';
import { BookOpen, Plus, RefreshCw, Search, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import type { KnowledgeEntry } from '../types.ts';

const CATEGORIES = [
  'positioning',
  'services',
  'offers',
  'ideal_customers',
  'value_propositions',
  'tone_of_voice',
  'sales_strategy',
  'objections',
  'case_studies',
];

export function KnowledgeBasePage() {
  const [entries, setEntries] = useState<KnowledgeEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<KnowledgeEntry | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('services');
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Array<{ chunk_text: string; similarity: number }>>([]);
  const [searching, setSearching] = useState(false);
  const [syncingOffer, setSyncingOffer] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ entries: KnowledgeEntry[] }>('/api/knowledge');
      setEntries(res.entries);
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Failed to load knowledge base.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const openAdd = () => {
    setEditing(null);
    setTitle('');
    setCategory('services');
    setContent('');
    setShowModal(true);
  };

  const openEdit = (e: KnowledgeEntry) => {
    setEditing(e);
    setTitle(e.title);
    setCategory(e.category);
    setContent(e.content);
    setShowModal(true);
  };

  const handleSave = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setSaving(true);
    setBanner(null);
    try {
      if (editing) {
        await apiFetch(`/api/knowledge/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ title, category, content }),
        });
        setBanner(`Updated & re-indexed "${title}".`);
      } else {
        await apiFetch('/api/knowledge', {
          method: 'POST',
          body: JSON.stringify({ title, category, content }),
        });
        setBanner(`Added & indexed "${title}".`);
      }
      setShowModal(false);
      await load();
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleUploadDoc = (file: File) => {
    const reader = new FileReader();
    reader.onload = async () => {
      const text = String(reader.result || '').trim();
      if (!text) return;
      setTitle(file.name.replace(/\.(txt|md|csv)$/i, ''));
      setContent(text);
      setShowModal(true);
    };
    reader.readAsText(file);
  };

  const handleReindex = async (id: string) => {
    setBanner(null);
    try {
      const res = await apiFetch<{ chunks: number }>(`/api/knowledge/${id}/reindex`, { method: 'POST' });
      setBanner(`Indexed ${res.chunks} Knowledge Base chunk(s).`);
      await load();
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Reindexing failed.');
    }
  };

  const handleDelete = async (id: string) => {
    setBanner(null);
    try {
      await apiFetch(`/api/knowledge/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const handleSemanticSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    try {
      const res = await apiFetch<{ results: Array<{ chunk_text: string; similarity: number }> }>(
        '/api/knowledge/search',
        {
          method: 'POST',
          body: JSON.stringify({ query: searchQuery }),
        }
      );
      setSearchResults(res.results);
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Semantic search failed.');
    } finally {
      setSearching(false);
    }
  };

  const handleSyncGlideOffer = async () => {
    setSyncingOffer(true);
    setBanner(null);
    try {
      const res = await apiFetch<{
        added: number;
        updated: number;
        preservedCustom: number;
        entries: KnowledgeEntry[];
      }>('/api/knowledge/apply-glide-offer', { method: 'POST' });
      setEntries(res.entries || []);
      setBanner(
        `GLIDE Offer Playbooks synced: ${res.added} added, ${res.updated} updated, ${res.preservedCustom} custom entry(ies) preserved.`
      );
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Failed to sync GLIDE offer playbooks.');
    } finally {
      setSyncingOffer(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-white tracking-tight">AI Knowledge Base</h1>
          <p className="text-sm text-slate-400 mt-0.5">
            GLIDE Media offers, value propositions, objection handling, and case studies retrieved semantically before writing emails.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={syncingOffer}
            onClick={handleSyncGlideOffer}
            className="px-3.5 py-2 text-xs font-medium bg-[#0F1629] hover:bg-slate-800 border border-blue-500/40 disabled:opacity-50 text-blue-300 rounded-lg flex items-center gap-2 whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5 text-blue-400" />
            <span>{syncingOffer ? 'Syncing Playbooks...' : 'Sync Updated GLIDE Offer Playbooks'}</span>
          </button>
          <label className="px-3.5 py-2 text-xs font-medium bg-[#0F1629] hover:bg-slate-800 border border-slate-700/80 text-slate-200 rounded-lg flex items-center gap-2 cursor-pointer whitespace-nowrap">
            <Upload className="w-3.5 h-3.5" />
            <span>Upload .txt / .md</span>
            <input
              type="file"
              accept=".txt,.md"
              className="hidden"
              onChange={(e) => e.target.files?.[0] && handleUploadDoc(e.target.files[0])}
            />
          </label>
          <button
            onClick={openAdd}
            className="px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Knowledge</span>
          </button>
        </div>
      </div>

      {/* GLIDE Multi-Service HVAC Growth Positioning Summary */}
      <div className="bg-[#0B101E] border border-blue-500/30 rounded-lg p-4 space-y-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-white">GLIDE Multi-Service Positioning (HVAC Business Growth &amp; Automation)</span>
          <span className="text-[11px] text-blue-300 font-mono">Non-destructive sync preserves custom edits</span>
        </div>
        <p className="text-slate-300 leading-relaxed">
          GLIDE is a business growth and automation agency for HVAC businesses offering estimate appointment generation (testing 3–5 additional estimate appointments with nothing upfront — never framed as a guarantee), website design &amp; improvement, online &amp; social media presence, AI-powered receptionists, missed-call recovery, and lead follow-up automation. Each email selects the best-fit angle without forcing AI receptionists or every service into every message.
        </p>
      </div>

      {banner && (
        <div className="text-xs px-4 py-2.5 rounded-lg border border-slate-700 bg-[#0B101E] text-slate-200 flex items-center justify-between">
          <span>{banner}</span>
          <button onClick={() => setBanner(null)} className="text-slate-400 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Semantic Retrieval Sandbox */}
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 space-y-3">
        <div className="text-xs font-semibold text-white">Knowledge Base Retrieval Tester (Neural Embeddings / Local Fallback)</div>
        <form onSubmit={handleSemanticSearch} className="flex gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Test what the Copywriter Agent retrieves, e.g. 'HVAC emergency calls after 5pm'"
              className="w-full bg-[#060913] border border-slate-800 rounded-lg pl-9 pr-3 py-2 text-xs text-white"
            />
          </div>
          <button
            type="submit"
            disabled={searching}
            className="px-4 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-white rounded-lg whitespace-nowrap"
          >
            {searching ? 'Searching...' : 'Test Retrieval'}
          </button>
        </form>
        {searchResults.length > 0 && (
          <div className="divide-y divide-slate-800/60 pt-2">
            {searchResults.map((r, i) => (
              <div key={i} className="py-2.5 text-xs space-y-1">
                <div className="font-mono text-[11px] text-blue-400 tabular-nums">
                  Similarity: {(r.similarity * 100).toFixed(1)}%
                </div>
                <p className="text-slate-300 leading-relaxed whitespace-pre-wrap">{r.chunk_text}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Knowledge Entries */}
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg divide-y divide-slate-800/70">
        {loading ? (
          <div className="p-6 text-xs text-slate-400">Loading knowledge base...</div>
        ) : entries.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-400">
            No knowledge entries yet. Add GLIDE Media service details so the AI Copywriter stays grounded.
          </div>
        ) : (
          entries.map((entry) => (
            <div key={entry.id} className="p-5 flex flex-col md:flex-row md:items-start justify-between gap-4">
              <div className="space-y-1.5 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <BookOpen className="w-4 h-4 text-blue-400 shrink-0" />
                  <h3 className="text-sm font-semibold text-white">{entry.title}</h3>
                  <span className="text-xs text-slate-500">·</span>
                  <span className="text-xs text-slate-400 capitalize">{entry.category.replace(/_/g, ' ')}</span>
                  <span className="text-xs text-slate-500">·</span>
                  <span className={`text-xs font-mono ${entry.status === 'indexed' ? 'text-emerald-400' : 'text-amber-400'}`}>
                    {entry.status === 'indexed' ? `${entry.chunk_count} vectors` : 'Pending embedding'}
                  </span>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed whitespace-pre-wrap">{entry.content}</p>
              </div>
              <div className="flex items-center gap-3 text-xs shrink-0">
                <button
                  onClick={() => handleReindex(entry.id)}
                  className="text-blue-400 hover:text-blue-300 inline-flex items-center gap-1"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Re-embed</span>
                </button>
                <button onClick={() => openEdit(entry)} className="text-slate-300 hover:text-white">
                  Edit
                </button>
                <button onClick={() => handleDelete(entry.id)} className="text-slate-500 hover:text-rose-400">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">
                {editing ? 'Edit Knowledge Entry' : 'Add Knowledge Entry'}
              </h2>
              <button onClick={() => setShowModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSave} className="space-y-4 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">Title *</label>
                <input
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Category</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white capitalize"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c.replace(/_/g, ' ')}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Content *</label>
                <textarea
                  required
                  rows={8}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white leading-relaxed"
                />
              </div>
              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white font-medium rounded-lg"
                >
                  {saving ? 'Saving & Embedding...' : 'Save & Index'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
