import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Link2Off,
  MapPin,
  PhoneCall,
  Share2,
  ShieldAlert,
} from 'lucide-react';
import { journeyApi } from '../../api/endpoints';
import { useToast } from '../../context/ToastContext';
import { Button, Modal } from '../ui/Primitives';

/**
 * Generates and manages a revocable public live-trip share summary & link.
 */
export function ShareTripModal({ open, onClose, group, journey, totalPassengers = 1 }) {
  const { showToast } = useToast();
  const [token, setToken] = useState('');
  const [loading, setLoading] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [copied, setCopied] = useState(false);

  const loadOrCreateToken = useCallback(async () => {
    if (!journey?._id) return;
    setLoading(true);
    try {
      const data = await journeyApi.createShare(journey._id);
      setToken(data?.token || '');
    } catch (error) {
      showToast({ type: 'error', title: 'Could not create share link', message: error.message });
    } finally {
      setLoading(false);
    }
  }, [journey?._id, showToast]);

  useEffect(() => {
    if (open) {
      setCopied(false);
      loadOrCreateToken();
    }
  }, [open, loadOrCreateToken]);

  if (!open) return null;

  const shareUrl = token ? `${window.location.origin}/?trip=${token}` : '';
  const statusLabel = journey?.status === 'IN_PROGRESS' ? 'In progress' : journey?.status || 'Active';
  const summaryLines = [
    `Rideshare Trip Update (${statusLabel})`,
    `Pickup: ${group?.pickupLocation?.address || 'Pickup point'}`,
    `Destination: ${group?.destination?.address || 'Destination'}`,
    `Passengers: ${totalPassengers}`,
    shareUrl ? `Live tracking link: ${shareUrl}` : null,
  ].filter(Boolean);
  const summaryText = summaryLines.join('\n');

  const handleCopySummary = async () => {
    try {
      await navigator.clipboard.writeText(summaryText);
      setCopied(true);
      showToast({ type: 'success', title: 'Trip summary copied' });
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      showToast({ type: 'error', title: 'Clipboard copy failed' });
    }
  };

  const handleWebShare = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Rideshare Live Trip',
          text: summaryText,
          ...(shareUrl ? { url: shareUrl } : {}),
        });
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }
    await handleCopySummary();
  };

  const handleRevoke = async () => {
    if (!journey?._id) return;
    setRevoking(true);
    try {
      await journeyApi.revokeShare(journey._id);
      setToken('');
      showToast({
        type: 'info',
        title: 'Share link revoked',
        message: 'Anyone opening the old link can no longer view this trip.',
      });
    } catch (error) {
      showToast({ type: 'error', title: 'Could not revoke link', message: error.message });
    } finally {
      setRevoking(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Share trip status"
      subtitle="Share the trip route and status with trusted contacts. The link shows your live location while you have sharing turned on."
    >
      <div className="space-y-4">
        <div className="rounded-2xl border border-emerald-950/10 bg-[#f6faf7] p-3.5 text-xs text-[#0b1f16]">
          <p className="font-bold">Summary preview</p>
          <pre className="mt-2 whitespace-pre-wrap break-all font-sans text-xs leading-relaxed text-slate-700">
            {loading ? 'Preparing live trip link...' : summaryText}
          </pre>
        </div>

        <p className="text-[11px] text-slate-500">
          Privacy: External viewers cannot see rider names, phone numbers, or chat messages.
        </p>

        <div className="flex flex-wrap gap-2">
          <Button
            className="flex-1"
            onClick={handleWebShare}
            disabled={loading}
          >
            <Share2 className="h-4 w-4" />
            Share trip
          </Button>
          <Button
            variant="outline"
            onClick={handleCopySummary}
            disabled={loading}
          >
            {copied ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>

        {token && (
          <div className="border-t border-slate-100 pt-3">
            <Button
              size="sm"
              variant="danger"
              className="w-full"
              loading={revoking}
              onClick={handleRevoke}
            >
              <Link2Off className="h-3.5 w-3.5" />
              Revoke shared link
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}

/**
 * Safety-first SOS dialog: immediate 112 call link, coordinate copy (with
 * GPS-unavailable state), and confirmed urgent alert to the active journey group.
 */
export function SosModal({
  open,
  onClose,
  journey,
  latestCoordinates = null,
}) {
  const { showToast } = useToast();
  const [coords, setCoords] = useState(latestCoordinates);
  const [gpsStatus, setGpsStatus] = useState(latestCoordinates ? 'READY' : 'CHECKING');
  const [confirmReady, setConfirmReady] = useState(false);
  const [sendingAlert, setSendingAlert] = useState(false);
  const [copiedCoords, setCopiedCoords] = useState(false);

  // Sync or look up best current coordinates when dialog opens
  useEffect(() => {
    if (!open) return undefined;
    setConfirmReady(false);
    setCopiedCoords(false);

    if (Array.isArray(latestCoordinates) && latestCoordinates.length === 2) {
      setCoords(latestCoordinates);
      setGpsStatus('READY');
      return undefined;
    }

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setCoords(null);
      setGpsStatus('UNAVAILABLE');
      return undefined;
    }

    let active = true;
    setGpsStatus('CHECKING');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (!active) return;
        setCoords([pos.coords.longitude, pos.coords.latitude]);
        setGpsStatus('READY');
      },
      () => {
        if (!active) return;
        setCoords(null);
        setGpsStatus('UNAVAILABLE');
      },
      { enableHighAccuracy: true, timeout: 6000, maximumAge: 15000 }
    );

    return () => {
      active = false;
    };
  }, [open, latestCoordinates]);

  if (!open) return null;

  const hasCoords = Array.isArray(coords) && coords.length === 2;
  const coordsDisplay = hasCoords
    ? `${coords[1].toFixed(5)}, ${coords[0].toFixed(5)}`
    : gpsStatus === 'CHECKING'
      ? 'Checking GPS location...'
      : 'GPS location unavailable';

  const handleCopyCoords = async () => {
    if (!hasCoords) return;
    try {
      await navigator.clipboard.writeText(coordsDisplay);
      setCopiedCoords(true);
      showToast({ type: 'success', title: 'Coordinates copied', message: coordsDisplay });
      window.setTimeout(() => setCopiedCoords(false), 2500);
    } catch {
      showToast({ type: 'error', title: 'Could not copy coordinates' });
    }
  };

  const handleSendGroupAlert = async () => {
    if (!journey?._id || sendingAlert) return;
    setSendingAlert(true);
    try {
      await journeyApi.sendSos(journey._id, hasCoords ? { coordinates: coords } : {});
      showToast({
        type: 'error',
        title: 'SOS saved in group chat',
        message: 'Online riders may see an alert. Delivery is unconfirmed. Use the call button if you need emergency services.',
      });
      onClose?.();
    } catch (error) {
      showToast({ type: 'error', title: 'Could not send SOS alert', message: error.message });
    } finally {
      setSendingAlert(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Emergency SOS"
      subtitle="Call emergency services or post an alert in your ride group."
    >
      <div className="space-y-4">
        {/* Immediate 112 calling: single tap, never gated behind confirmation */}
        <a
          href="tel:112"
          className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-[#b91c1c] px-5 text-sm font-extrabold text-white shadow-sm transition hover:bg-[#991b1b]"
        >
          <PhoneCall className="h-4 w-4" />
          Call Emergency Services — 112
        </a>

        {/* Current coordinates card */}
        <div className="flex items-center justify-between gap-2 rounded-2xl border border-emerald-950/10 bg-[#f6faf7] p-3">
          <div className="min-w-0">
            <p className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-slate-500">
              <MapPin className="h-3.5 w-3.5 text-emerald-700" />
              Current coordinates
            </p>
            <p className="mt-0.5 truncate text-xs font-bold text-[#0b1f16]">
              {coordsDisplay}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={!hasCoords}
            onClick={handleCopyCoords}
          >
            {copiedCoords ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedCoords ? 'Copied' : 'Copy'}
          </Button>
        </div>

        {/* Guarded urgent alert to prevent accidental single-tap SOS broadcast */}
        <div className="rounded-2xl border border-[#f8c6c6] bg-[#fde8e8]/60 p-3.5">
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#b91c1c]" />
            <div className="text-xs text-[#7f1d1d]">
              <p className="font-bold">Alert journey group</p>
              <p className="mt-0.5 leading-relaxed">
                Posts an SOS with available coordinates to group chat and sends an in-app alert to connected riders. The SOS does not call emergency services or send SMS.
              </p>
            </div>
          </div>

          <label className="mt-3 flex cursor-pointer items-center gap-2 rounded-xl bg-white/80 px-3 py-2 text-xs font-semibold text-[#7f1d1d]">
            <input
              type="checkbox"
              checked={confirmReady}
              onChange={(e) => setConfirmReady(e.target.checked)}
              className="h-4 w-4 accent-[#b91c1c]"
            />
            Confirm sending an emergency alert to the group
          </label>

          <Button
            variant="danger"
            className="mt-2.5 w-full"
            disabled={!confirmReady || sendingAlert}
            loading={sendingAlert}
            onClick={handleSendGroupAlert}
          >
            <ShieldAlert className="h-4 w-4" />
            Send Urgent Alert to Group
          </Button>
        </div>
      </div>
    </Modal>
  );
}

