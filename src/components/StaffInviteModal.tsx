import React, { useEffect, useState } from 'react';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { Check, Copy } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { SCHEMA_LIMITS, type Property, type StaffInvite, type UserProfile } from '../types';
import { clampStr, generateInviteCode, isOwnerRole, normalizeEmail } from '../utils/format';
import { BottomSheet } from './BottomSheet';

interface StaffInviteModalProps {
  open: boolean;
  onClose: () => void;
  currentUser: UserProfile;
  properties: Property[];
  onCreated: (invite: StaffInvite) => void;
}

export const StaffInviteModal: React.FC<StaffInviteModalProps> = ({
  open,
  onClose,
  currentUser,
  properties,
  onCreated,
}) => {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'manager' | 'admin' | 'owner'>('manager');
  const [selectedPropIds, setSelectedPropIds] = useState<string[]>([]);
  const [createdCode, setCreatedCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const isOwner = isOwnerRole(currentUser.role);
  const availableRoles: Array<'manager' | 'admin' | 'owner'> = isOwner
    ? ['manager', 'admin', 'owner']
    : ['manager'];
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setFullName('');
      setEmail('');
      setRole('manager');
      setSelectedPropIds(properties.map((p) => p.id).slice(0, 20));
      setCreatedCode('');
      setCopied(false);
      setError(null);
    }
  }, [open, properties]);

  const toggleProp = (propId: string) => {
    setSelectedPropIds((prev) =>
      prev.includes(propId) ? prev.filter((id) => id !== propId) : [...prev, propId].slice(0, 20),
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanName = clampStr(fullName, SCHEMA_LIMITS.fullNameMax);
    const cleanEmail = normalizeEmail(email);
    if (!cleanName || !cleanEmail) {
      setError('Name and email address are required.');
      return;
    }
    const effectiveRole: 'manager' | 'admin' | 'owner' = isOwner ? role : 'manager';
    if (!isOwner && role !== 'manager') {
      setError('Only owners may invite Admin or Owner accounts.');
      return;
    }

    const inviteCode = generateInviteCode();
    setSaving(true);
    try {
      const inviteDoc: StaffInvite = {
        inviteCode,
        email: cleanEmail,
        fullName: cleanName,
        role: effectiveRole,
        propertyIds: selectedPropIds,
        used: false,
        usedByUid: '',
        createdByUid: currentUser.uid,
      };
      await setDoc(doc(db, 'staffInvites', inviteCode), {
        ...inviteDoc,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setCreatedCode(inviteCode);
      onCreated(inviteDoc);
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.CREATE, 'staffInvites');
      }
      setError(err instanceof Error ? err.message : 'Could not create staff access code.');
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(createdCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={isOwner ? 'Invite Manager, Admin, or Owner' : 'Invite Property Manager'}
      subtitle="Generate a single-use access code tied strictly to their email address."
    >
      {createdCode ? (
        <div className="space-y-4">
          <div className="rounded-xl bg-[#F0FDF4] border border-emerald-200 p-5 text-center">
            <p className="text-xs font-medium text-[#166534]">Single-use access code</p>
            <p className="mt-2 font-mono text-2xl font-semibold tracking-wider text-slate-900 select-all">
              {createdCode}
            </p>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="mt-4 inline-flex items-center gap-2 min-h-[42px] px-4 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] cursor-pointer"
            >
              {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              {copied ? 'Code copied' : 'Copy access code'}
            </button>
          </div>
          <p className="text-sm text-slate-600 leading-relaxed">
            Share this code with <strong>{email}</strong>. When they register using that exact email and enter this code, their account will automatically receive the <strong className="capitalize">{role}</strong> role.
          </p>
          <button
            type="button"
            onClick={onClose}
            className="w-full min-h-[44px] rounded-xl border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            Done
          </button>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {error && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">{error}</div>
          )}

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Full name</label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              maxLength={SCHEMA_LIMITS.fullNameMax}
              placeholder="e.g. Carlos Mendoza"
              className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Email address</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              maxLength={SCHEMA_LIMITS.emailMax}
              placeholder="manager@example.com"
              className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Role</label>
            <div className={`grid gap-2 ${availableRoles.length === 1 ? 'grid-cols-1' : 'grid-cols-3'}`}>
              {availableRoles.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRole(r)}
                  className={`min-h-[42px] rounded-xl border text-sm font-medium capitalize transition-colors cursor-pointer ${
                    role === r
                      ? 'border-[#14532D] bg-[#F0FDF4] text-[#14532D]'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
            {!isOwner && (
              <p className="mt-1.5 text-xs text-slate-500">
                Only owners can generate Admin or Owner access codes.
              </p>
            )}
          </div>

          {properties.length > 0 && (
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">Properties assigned</label>
              <div className="space-y-2 max-h-40 overflow-y-auto border border-slate-200 rounded-xl p-3">
                {properties.map((p) => (
                  <label key={p.id} className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedPropIds.includes(p.id)}
                      onChange={() => toggleProp(p.id)}
                      className="w-4 h-4 accent-[#14532D] rounded"
                    />
                    <span className="truncate">{p.name}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-4 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[44px] px-5 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] disabled:opacity-60 cursor-pointer"
            >
              {saving ? 'Generating...' : 'Generate Access Code'}
            </button>
          </div>
        </form>
      )}
    </BottomSheet>
  );
};
