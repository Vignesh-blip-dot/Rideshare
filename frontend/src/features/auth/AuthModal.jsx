import { useEffect, useRef, useState } from 'react';
import { Mail, Phone, ShieldCheck, UserCheck } from 'lucide-react';
import { authApi } from '../../api/endpoints';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { Button, Modal } from '../../components/ui/Primitives';

const USER_TYPES = [
  { value: 'student', label: 'Student' },
  { value: 'employee', label: 'Employee' },
  { value: 'parent', label: 'Parent' },
  { value: 'visitor', label: 'Visitor' },
  { value: 'other', label: 'Other' },
];

export function AuthModal() {
  const { user, setUser, authModalState, closeAuthModal, completeVerification, finishAuthFlow, logout } =
    useAuth();
  const { showToast } = useToast();

  const userRef = useRef(user);
  userRef.current = user;
  const [step, setStep] = useState('INPUT');

  const [email, setEmail] = useState('');
  const [linkEmail, setLinkEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [devOtp, setDevOtp] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [name, setName] = useState('');
  const [profilePhone, setProfilePhone] = useState('');
  const [userType, setUserType] = useState('other');
  const [affiliation, setAffiliation] = useState('');

  useEffect(() => {
    if (!authModalState.open) {
      setStep('INPUT');
      setOtp('');
      setDevOtp('');
      setErrorMsg('');
      setCooldown(0);
      return;
    }

    const currentUser = userRef.current;
    setErrorMsg('');
    setOtp('');
    setDevOtp('');

    if (currentUser && !currentUser.emailVerified) {
      setLinkEmail(currentUser.email || '');
      setStep('LINK_EMAIL');
    } else if (
      currentUser &&
      (!currentUser.profileCompleted || !currentUser.phone || !currentUser.name)
    ) {
      setName(currentUser.name || '');
      setProfilePhone(currentUser.phone || '');
      setUserType(currentUser.userType || 'other');
      setAffiliation(currentUser.affiliation || '');
      setStep('PROFILE');
    } else {
      setStep('INPUT');
    }
  }, [authModalState.open]);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setInterval(() => setCooldown((prev) => Math.max(0, prev - 1)), 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  const populateProfileDraft = (nextUser) => {
    setName(nextUser?.name || '');
    setProfilePhone(nextUser?.phone || '');
    setUserType(nextUser?.userType || 'other');
    setAffiliation(nextUser?.affiliation || '');
  };

  const sendEmailVerification = async (targetEmail) => {
    const data = await authApi.sendOtp({ channel: 'email', email: targetEmail });
    setEmail(data.email || targetEmail);
    setOtp('');
    setDevOtp(data.devOtp || '');
    setCooldown(60);
    setStep('OTP');
    showToast({
      type: 'info',
      title: 'Verification code sent',
      message: data.devOtp
        ? `Test verification code: ${data.devOtp}`
        : `Enter the 6-digit code sent to ${data.email || targetEmail}.`,
    });
  };

  const handleSendOtp = async (e) => {
    e?.preventDefault();
    setErrorMsg('');
    setSubmitting(true);
    try {
      await sendEmailVerification(email);
    } catch (error) {
      setErrorMsg(error.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setSubmitting(true);
    try {
      const data = await authApi.verifyOtp({ channel: 'email', email, otp });
      completeVerification(data);

      if (!data.user?.emailVerified) {
        setLinkEmail(data.user?.email || '');
        setOtp('');
        setDevOtp('');
        setCooldown(0);
        setStep('LINK_EMAIL');
      } else if (!data.user?.profileCompleted || !data.user?.phone || !data.user?.name) {
        populateProfileDraft(data.user);
        setStep('PROFILE');
      } else {
        showToast({ type: 'success', title: 'Signed in', message: 'Welcome back!' });
        finishAuthFlow(data.user);
      }
    } catch (error) {
      setErrorMsg(error.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendLinkEmailOtp = async (e) => {
    e?.preventDefault();
    setErrorMsg('');
    setSubmitting(true);
    try {
      const data = await authApi.sendLinkEmailOtp(linkEmail);
      setLinkEmail(data.email || linkEmail);
      setOtp('');
      setDevOtp(data.devOtp || '');
      setCooldown(60);
      setStep('LINK_EMAIL_OTP');
      showToast({
        type: 'info',
        title: 'Verification code sent',
        message: data.devOtp
          ? `Test verification code: ${data.devOtp}`
          : `Enter the 6-digit code sent to ${data.email || linkEmail}.`,
      });
    } catch (error) {
      setErrorMsg(error.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyLinkEmailOtp = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setSubmitting(true);
    try {
      const data = await authApi.verifyLinkEmailOtp(linkEmail, otp);
      setUser(data.user);

      if (!data.user?.profileCompleted || !data.user?.phone || !data.user?.name) {
        populateProfileDraft(data.user);
        setStep('PROFILE');
      } else {
        showToast({ type: 'success', title: 'Email verified', message: 'You are ready to ride!' });
        finishAuthFlow(data.user);
      }
    } catch (error) {
      setErrorMsg(error.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setSubmitting(true);
    try {
      const data = await authApi.updateProfile({
        name: name.trim(),
        phone: profilePhone.trim(),
        userType,
        affiliation: affiliation.trim() || null,
      });
      showToast({
        type: 'success',
        title: 'Account ready',
        message: 'You can now join and coordinate rides.',
      });
      finishAuthFlow(data.user);
    } catch (error) {
      setErrorMsg(error.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSwitchAccount = async () => {
    setErrorMsg('');
    await logout();
    setOtp('');
    setDevOtp('');
    setCooldown(0);
    setStep('INPUT');
  };

  const titles = {
    INPUT: {
      title: 'Sign in to Rideshare',
      subtitle:
        authModalState.reason ||
        'Sign in with your email to join or create rides.',
    },
    OTP: {
      title: 'Enter verification code',
      subtitle: `We sent a 6-digit code to ${email}.`,
    },
    LINK_EMAIL: {
      title: 'Verify your email',
      subtitle: 'Verify your email address to complete sign-in.',
    },
    LINK_EMAIL_OTP: {
      title: 'Enter verification code',
      subtitle: `We sent a 6-digit verification code to ${linkEmail}.`,
    },
    PROFILE: {
      title: 'Complete your details',
      subtitle: 'Add your name and a contact number. Your verified email is used to sign in.',
    },
  };

  return (
    <Modal
      open={authModalState.open}
      onClose={closeAuthModal}
      title={titles[step].title}
      subtitle={titles[step].subtitle}
    >
      {errorMsg && (
        <div className="mb-3 rounded-xl border border-[#f8c6c6] bg-[#fde8e8] px-3 py-2 text-xs font-medium text-[#b91c1c]">
          {errorMsg}
        </div>
      )}

      {step === 'INPUT' && (
        <form onSubmit={handleSendOtp} className="space-y-4">
          <div>
            <label htmlFor="sign-in-email" className="mb-1.5 block text-xs font-semibold text-[#0b1f16]">
              Email address
            </label>
            <div className="relative">
              <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                id="sign-in-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="h-11 w-full rounded-2xl border border-emerald-950/10 bg-[#f2f7f4] pl-9 pr-3 text-sm text-[#0b1f16] focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/15"
              />
            </div>
            <p className="mt-1.5 text-xs text-slate-500">We’ll email you a six-digit verification code.</p>
          </div>
          <Button type="submit" loading={submitting} className="w-full" size="lg">
            Send Verification Code
          </Button>
        </form>
      )}

      {step === 'OTP' && (
        <form onSubmit={handleVerifyOtp} className="space-y-4">
          {devOtp && (
            <div className="flex items-center justify-between rounded-2xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-900">
              <span>
                Test code: <strong className="font-bold tracking-wider">{devOtp}</strong>
              </span>
              <button
                type="button"
                onClick={() => setOtp(devOtp)}
                className="font-semibold text-emerald-700 underline"
              >
                Auto-fill
              </button>
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-[#0b1f16]">
              Verification code
            </label>
            <div className="relative">
              <ShieldCheck className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="6-digit code"
                className="h-11 w-full rounded-2xl border border-emerald-950/10 bg-[#f2f7f4] pl-9 pr-3 text-base font-semibold tracking-[0.25em] text-[#0b1f16] focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/15"
              />
            </div>
          </div>

          <Button type="submit" loading={submitting} className="w-full" size="lg">
            Verify & Continue
          </Button>

          <div className="flex items-center justify-between text-xs">
            <button
              type="button"
              onClick={() => {
                setErrorMsg('');
                setStep('INPUT');
              }}
              className="font-medium text-slate-500 hover:text-[#0b1f16]"
            >
              Change email
            </button>
            <button
              type="button"
              disabled={cooldown > 0 || submitting}
              onClick={handleSendOtp}
              className="font-semibold text-emerald-700 hover:text-emerald-800 disabled:text-slate-400"
            >
              {cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend OTP'}
            </button>
          </div>
        </form>
      )}

      {step === 'LINK_EMAIL' && (
        <form onSubmit={handleSendLinkEmailOtp} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-[#0b1f16]">
              Email address <span className="text-[#b91c1c]">*</span>
            </label>
            <div className="relative">
              <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="email"
                required
                value={linkEmail}
                onChange={(e) => setLinkEmail(e.target.value)}
                placeholder="you@gmail.com"
                className="h-11 w-full rounded-2xl border border-emerald-950/10 bg-[#f2f7f4] pl-9 pr-3 text-sm text-[#0b1f16] focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/15"
              />
            </div>
          </div>

          <Button type="submit" loading={submitting} className="w-full" size="lg">
            Send Verification Code
          </Button>

          <button
            type="button"
            onClick={handleSwitchAccount}
            className="w-full text-center text-xs font-medium text-slate-500 hover:text-[#0b1f16]"
          >
            Use a different account
          </button>
        </form>
      )}

      {step === 'LINK_EMAIL_OTP' && (
        <form onSubmit={handleVerifyLinkEmailOtp} className="space-y-4">
          {devOtp && (
            <div className="flex items-center justify-between rounded-2xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-900">
              <span>
                Test code: <strong className="font-bold tracking-wider">{devOtp}</strong>
              </span>
              <button
                type="button"
                onClick={() => setOtp(devOtp)}
                className="font-semibold text-emerald-700 underline"
              >
                Auto-fill
              </button>
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-[#0b1f16]">
              Email verification code
            </label>
            <div className="relative">
              <ShieldCheck className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="6-digit code"
                className="h-11 w-full rounded-2xl border border-emerald-950/10 bg-[#f2f7f4] pl-9 pr-3 text-base font-semibold tracking-[0.25em] text-[#0b1f16] focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/15"
              />
            </div>
          </div>

          <Button type="submit" loading={submitting} className="w-full" size="lg">
            Verify Email & Continue
          </Button>

          <div className="flex items-center justify-between text-xs">
            <button
              type="button"
              onClick={() => {
                setErrorMsg('');
                setStep('LINK_EMAIL');
              }}
              className="font-medium text-slate-500 hover:text-[#0b1f16]"
            >
              Change email
            </button>
            <button
              type="button"
              disabled={cooldown > 0 || submitting}
              onClick={handleSendLinkEmailOtp}
              className="font-semibold text-emerald-700 hover:text-emerald-800 disabled:text-slate-400"
            >
              {cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend OTP'}
            </button>
          </div>
        </form>
      )}

      {step === 'PROFILE' && (
        <form onSubmit={handleSaveProfile} className="space-y-3.5">
          {user?.email && (
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-emerald-200 bg-emerald-50/80 px-3 py-2 text-xs text-emerald-900">
              <span className="flex min-w-0 items-center gap-1.5">
                <Mail className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                <span className="truncate font-semibold">{user.email}</span>
              </span>
              <span className="shrink-0 font-bold text-emerald-700">Verified</span>
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#0b1f16]">
              Your name <span className="text-[#b91c1c]">*</span>
            </label>
            <div className="relative">
              <UserCheck className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Prasad"
                className="h-11 w-full rounded-2xl border border-emerald-950/10 bg-[#f2f7f4] pl-9 pr-3 text-sm text-[#0b1f16] focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/15"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#0b1f16]">
              Mobile number <span className="text-[#b91c1c]">*</span>
            </label>
            <div className="relative">
              <Phone className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="tel"
                required
                value={profilePhone}
                onChange={(e) => setProfilePhone(e.target.value)}
                placeholder="+919876543210"
                className="h-11 w-full rounded-2xl border border-emerald-950/10 bg-[#f2f7f4] pl-9 pr-3 text-sm text-[#0b1f16] focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/15"
              />
            </div>
            <p className="mt-1 text-[11px] text-slate-500">
              Shared with your group members to coordinate pickup.
            </p>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#0b1f16]">
              I am travelling as
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {USER_TYPES.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setUserType(opt.value)}
                  className={`rounded-xl border px-2.5 py-2 text-xs font-semibold transition-colors ${
                    userType === opt.value
                      ? 'border-emerald-600 bg-emerald-50 text-emerald-900'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-[#f6faf7]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#0b1f16]">
              Affiliation <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <input
              type="text"
              value={affiliation}
              onChange={(e) => setAffiliation(e.target.value)}
              placeholder="College, company, or neighbourhood"
              className="h-11 w-full rounded-2xl border border-emerald-950/10 bg-[#f2f7f4] px-3 text-sm text-[#0b1f16] focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/15"
            />
          </div>

          <Button type="submit" loading={submitting} className="w-full" size="lg">
            Finish Setup
          </Button>

          <button
            type="button"
            onClick={handleSwitchAccount}
            className="w-full text-center text-xs font-medium text-slate-500 hover:text-[#0b1f16]"
          >
            Use a different account
          </button>
        </form>
      )}
    </Modal>
  );
}
