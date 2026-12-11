import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, ArrowLeft, Clock, MapPin, Navigation, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import { journeyApi } from '../../api/endpoints';
import { LiveJourneyMap } from '../../components/journey/LiveJourneyMap';
import { Badge, Button, Card } from '../../components/ui/Primitives';
import { formatDateTime, formatTime } from '../../utils/formatters';

const STATUS_META = {
  NOT_STARTED: { label: 'Scheduled', tone: 'green' },
  IN_PROGRESS: { label: 'Live · In Progress', tone: 'emerald' },
  COMPLETED: { label: 'Completed', tone: 'slate' },
  CANCELLED: { label: 'Cancelled', tone: 'rose' },
};

/**
 * Public, privacy-preserving live trip tracker rendered for /?trip=<token>.
 * Displays only pickup, destination, passenger count, status, and the link creator's shared position.
 */
export function SharedTripView({ token, onExit }) {
  const [trip, setTrip] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchTrip = useCallback(
    async ({ silent = false } = {}) => {
      if (!token) return;
      if (!silent) setLoading(true);
      try {
        const data = await journeyApi.getShared(token);
        setTrip(data?.trip || null);
        setError('');
      } catch (err) {
        setError(err?.message || 'This shared trip link is invalid or has been revoked.');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [token]
  );

  useEffect(() => {
    fetchTrip();
  }, [fetchTrip]);

  // Refresh periodically while trip is active
  useEffect(() => {
    if (!trip || !['NOT_STARTED', 'IN_PROGRESS'].includes(trip.status)) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchTrip({ silent: true });
      }
    }, 8000);
    return () => window.clearInterval(timer);
  }, [trip, fetchTrip]);

  const statusInfo = STATUS_META[trip?.status] || STATUS_META.IN_PROGRESS;

  return (
    <div className="min-h-screen bg-[#f6faf7] px-4 py-6 text-[#0b1f16]">
      <div className="mx-auto max-w-2xl space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-emerald-600 text-sm font-extrabold text-white">
              R
            </span>
            <div>
              <p className="text-sm font-extrabold leading-tight">Rideshare Live Trip</p>
              <p className="text-[11px] font-medium text-slate-500">Shared trip details</p>
            </div>
          </div>
          <Button size="sm" variant="outline" onClick={onExit}>
            <ArrowLeft className="h-3.5 w-3.5" />
            Open App
          </Button>
        </div>

        {loading ? (
          <Card className="p-8 text-center text-sm font-medium text-slate-500">
            Loading shared trip details...
          </Card>
        ) : error ? (
          <Card className="border-[#f8c6c6] bg-white p-6 text-center">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#fde8e8] text-[#b91c1c]">
              <AlertCircle className="h-6 w-6" />
            </div>
            <h1 className="text-base font-extrabold text-[#0b1f16]">Link unavailable</h1>
            <p className="mt-1 text-xs text-slate-600">{error}</p>
            <Button className="mt-4" onClick={onExit}>
              Go to Rideshare Home
            </Button>
          </Card>
        ) : trip ? (
          <>
            <Card className="p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Badge tone={statusInfo.tone}>
                  {trip.status === 'IN_PROGRESS' && (
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
                  )}
                  {statusInfo.label}
                </Badge>
                <button
                  type="button"
                  onClick={() => fetchTrip()}
                  className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh
                </button>
              </div>

              <h1 className="mt-3 break-words text-lg font-extrabold text-[#0b1f16]">
                {trip.pickupLocation?.address || 'Pickup'} → {trip.destination?.address || 'Drop'}
              </h1>

              <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-slate-600 sm:grid-cols-3">
                <div className="flex items-center gap-1.5 rounded-2xl bg-[#f2f7f4] px-3 py-2">
                  <Users className="h-3.5 w-3.5 text-emerald-700" />
                  <span className="font-semibold text-[#0b1f16]">
                    {trip.passengerCount} {trip.passengerCount === 1 ? 'passenger' : 'passengers'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 rounded-2xl bg-[#f2f7f4] px-3 py-2">
                  <Clock className="h-3.5 w-3.5 text-emerald-700" />
                  <span className="font-semibold text-[#0b1f16]">
                    Start {formatTime(trip.expectedDeparture)}
                  </span>
                </div>
                <div className="col-span-2 flex items-center gap-1.5 rounded-2xl bg-[#f2f7f4] px-3 py-2 sm:col-span-1">
                  <Navigation className="h-3.5 w-3.5 text-emerald-700" />
                  <span className="font-semibold text-[#0b1f16]">
                    {trip.activeLocationCount || 0} sharing live
                  </span>
                </div>
              </div>

              {(trip.startedAt || trip.endedAt) && (
                <p className="mt-3 flex items-center gap-1.5 text-[11px] text-slate-500">
                  <MapPin className="h-3.5 w-3.5 text-emerald-700" />
                  {trip.endedAt
                    ? `Trip ended ${formatDateTime(trip.endedAt)}`
                    : `Trip started ${formatDateTime(trip.startedAt)}`}
                </p>
              )}
            </Card>

            <Card className="p-3">
              <LiveJourneyMap
                pickupLocation={trip.pickupLocation}
                destination={trip.destination}
                memberLocations={trip.anonymizedLocations || []}
                journeyStatus={trip.status}
                anonymizeRiders
                heightClass="h-72 sm:h-80"
              />
              <p className="mt-2.5 flex items-center gap-1.5 px-1 text-[11px] text-slate-500">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
                This map shows the link creator’s position while they share it. Rider names are omitted.
              </p>
            </Card>
          </>
        ) : null}
      </div>
    </div>
  );
}

