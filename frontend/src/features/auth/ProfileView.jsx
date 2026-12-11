import { useEffect, useState } from 'react';
import { LogOut, Mail, Phone, ShieldCheck, UserCircle2 } from 'lucide-react';
import { authApi, requestApi } from '../../api/endpoints';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { Badge, Button, Card } from '../../components/ui/Primitives';

const USER_TYPES = [
  { value: 'student', label: 'Student' },
  { value: 'employee', label: 'Employee' },
  { value: 'parent', label: 'Parent' },
  { value: 'visitor', label: 'Visitor' },
  { value: 'other', label: 'Other' },
];

export function ProfileView({ activeRequest, onRequestChanged, onNavigate }) {
  const { user, isVerified, setUser, openAuthModal, logout } = useAuth();
  const { showToast } = useToast();

  const [name, setName] = useState(user?.name || '');
  const [phone, setPhone] = useState(user?.phone || '');
  const [userType, setUserType] = useState(user?.userType || 'other');
  const [affiliation, setAffiliation] = useState(user?.affiliation || '');
  const [saving, setSaving] = useState(false);
  const [cancellingReq, setCancellingReq] = useState(false);

  useEffect(() => {
    setName(user?.name || '');
    setPhone(user?.phone || '');
    setUserType(user?.userType || 'other');
    setAffiliation(user?.affiliation || '');
  }, [user]);

  if (!isVerified) {
    const partialAccount = Boolean(user);
    return (
      <div className="mx-auto max-w-lg space-y-4">
        <Card className="p-6 text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600">
            <UserCircle2 className="h-8 w-8" />
          </div>
          <Badge tone="green" className="mb-2">
            {partialAccount ? 'Setup Incomplete' : 'Guest Session'}
          </Badge>
          <h1 className="text-lg font-bold text-[#0b1f16]">
            {partialAccount ? 'Finish verifying your account' : 'Browsing as a guest'}
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            Sign in with your email to create ride requests, join groups, and
            use group chat.
          </p>
          <Button
            className="mt-5 w-full"
            size="lg"
            onClick={() =>
              openAuthModal({
                reason: 'Sign in with your email to join or host rides.',
              })
            }
          >
            {partialAccount ? 'Complete Setup' : 'Sign In'}
          </Button>
          {partialAccount && (
            <button
              type="button"
              onClick={logout}
              className="mt-3 text-xs font-medium text-slate-500 hover:text-[#0b1f16]"
            >
              Sign out and switch account
            </button>
          )}
        </Card>
      </div>
    );
  }

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const data = await authApi.updateProfile({
        name: name.trim(),
        phone: phone.trim(),
        userType,
        affiliation: affiliation.trim() || null,
      });
      setUser(data.user);
      showToast({ type: 'success', title: 'Profile updated' });
    } catch (error) {
      showToast({ type: 'error', title: 'Update failed', message: error.message });
    } finally {
      setSaving(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    showToast({ type: 'info', title: 'Signed out', message: 'Switched back to guest browsing.' });
    onNavigate('home');
  };

  const handleCancelActiveRequest = async () => {
    if (!activeRequest?._id) return;
    setCancellingReq(true);
    try {
      await requestApi.cancel(activeRequest._id);
      showToast({ type: 'info', title: 'Travel request cancelled' });
      await onRequestChanged?.();
    } catch (error) {
      showToast({ type: 'error', title: 'Cancel failed', message: error.message });
    } finally {
      setCancellingReq(false);
    }
  };

  return (
    <div className="mx-auto max-w-lg space-y-4">
      <Card>
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-emerald-600 to-teal-700 text-lg font-bold text-white">
              {(user?.name || 'R')[0].toUpperCase()}
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-base font-bold text-[#0b1f16]">
                {user?.name || 'Complete your profile'}
              </h1>
              <p className="flex items-center gap-1 truncate text-xs text-slate-500">
                <Mail className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{user?.email}</span>
              </p>
              <p className="flex items-center gap-1 text-xs text-slate-500">
                <Phone className="h-3.5 w-3.5 shrink-0" />
                <span>{user?.phone}</span>
              </p>
            </div>
          </div>
          <Badge tone="green" className="shrink-0">
            <ShieldCheck className="h-3.5 w-3.5" />
            Verified
          </Badge>
        </div>

        {activeRequest && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-emerald-50/70 px-3.5 py-2.5 text-xs">
            <span className="text-slate-600">
              Active travel request:{' '}
              <strong className="font-semibold text-[#0b1f16]">{activeRequest.status}</strong>
            </span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={cancellingReq}
                onClick={handleCancelActiveRequest}
                className="font-semibold text-[#b91c1c] hover:underline disabled:opacity-50"
              >
                {cancellingReq ? 'Cancelling...' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => onNavigate(activeRequest.status === 'MATCHED' ? 'group' : 'matching')}
                className="font-semibold text-emerald-700 hover:underline"
              >
                View
              </button>
            </div>
          </div>
        )}
      </Card>

      <Card>
        <h2 className="mb-3 text-sm font-bold text-[#0b1f16]">Account details</h2>
        <form onSubmit={handleSave} className="space-y-3.5">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-xs font-semibold text-[#0b1f16]">Email</label>
              <span className="text-[11px] font-semibold text-emerald-700">Verified</span>
            </div>
            <input
              type="email"
              readOnly
              value={user?.email || ''}
              className="h-11 w-full rounded-2xl border border-emerald-950/10 bg-slate-100 px-3.5 text-sm text-slate-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#0b1f16]">Name</label>
            <input
              type="text"
              required
              minLength={2}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="h-11 w-full rounded-2xl border border-emerald-950/10 bg-[#f2f7f4] px-3.5 text-sm text-[#0b1f16] focus:border-emerald-600 focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#0b1f16]">
              Mobile number
            </label>
            <input
              type="tel"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+919876543210"
              className="h-11 w-full rounded-2xl border border-emerald-950/10 bg-[#f2f7f4] px-3.5 text-sm text-[#0b1f16] focus:border-emerald-600 focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#0b1f16]">User type</label>
            <select
              value={userType}
              onChange={(e) => setUserType(e.target.value)}
              className="h-11 w-full rounded-2xl border border-emerald-950/10 bg-[#f2f7f4] px-3.5 text-sm text-[#0b1f16] focus:border-emerald-600 focus:bg-white focus:outline-none"
            >
              {USER_TYPES.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#0b1f16]">
              Affiliation <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <input
              type="text"
              value={affiliation}
              onChange={(e) => setAffiliation(e.target.value)}
              placeholder="College, company, or community"
              className="h-11 w-full rounded-2xl border border-emerald-950/10 bg-[#f2f7f4] px-3.5 text-sm text-[#0b1f16] focus:border-emerald-600 focus:bg-white focus:outline-none"
            />
          </div>

          <Button type="submit" loading={saving} className="w-full">
            Save Changes
          </Button>
        </form>
      </Card>

      <Button variant="danger" onClick={handleLogout} className="w-full">
        <LogOut className="h-4 w-4" />
        Log Out
      </Button>
    </div>
  );
}
