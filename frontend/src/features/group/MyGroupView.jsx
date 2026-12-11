import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Crown,
  FlaskConical,
  Lock,
  LogOut,
  MapPin,
  MessageSquare,
  Navigation,
  Play,
  Radio,
  RotateCcw,
  Search,
  Share2,
  ShieldAlert,
  Square,
  Users,
  X,
} from 'lucide-react';
import { connectionApi, groupApi, journeyApi } from '../../api/endpoints';
import { GroupChatSheet } from '../../components/chat/GroupChatSheet';
import { ShareTripModal, SosModal } from '../../components/journey/JourneySafetyModals';
import { LiveJourneyMap } from '../../components/journey/LiveJourneyMap';
import { StartJourneyModal } from '../../components/journey/StartJourneyModal';
import { Badge, Button, Card, EmptyState } from '../../components/ui/Primitives';
import { useAuth } from '../../context/AuthContext';
import { useSocket } from '../../context/SocketContext';
import { useToast } from '../../context/ToastContext';
import { formatTime } from '../../utils/formatters';

function getId(val) {
  if (!val) return '';
  return String(val._id || val.id || val);
}

function getBrowserCoordinates(timeoutMs = 7000) {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve(null);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve([pos.coords.longitude, pos.coords.latitude]),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 15000 }
    );
  });
}

function extractLngLat(loc) {
  const coords = loc?.coordinates?.coordinates || loc?.coordinates;
  if (Array.isArray(coords) && coords.length === 2) {
    const [lng, lat] = coords;
    if (Number.isFinite(lng) && Number.isFinite(lat)) return [lng, lat];
  }
  return null;
}

export function MyGroupView({
  activeGroup,
  activeRequest,
  onGroupChanged,
  onNavigate,
}) {
  const { user, isVerified, openAuthModal } = useAuth();
  const { socket } = useSocket();
  const { showToast } = useToast();

  const [connections, setConnections] = useState([]);
  const [journey, setJourney] = useState(null);
  const [busy, setBusy] = useState(false);
  const [startingJourney, setStartingJourney] = useState(false);
  const [checkingIn, setCheckingIn] = useState(false);

  // Modals & sheets
  const [chatOpen, setChatOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [warningCheckResult, setWarningCheckResult] = useState(null);
  const [pendingStartCoords, setPendingStartCoords] = useState(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [sosOpen, setSosOpen] = useState(false);

  // Live location opt-in state (strictly OFF by default)
  const [sharingLive, setSharingLive] = useState(false);
  const [myLiveCoords, setMyLiveCoords] = useState(null);
  const [gpsError, setGpsError] = useState('');
  const watchIdRef = useRef(null);
  const lastEmitAtRef = useRef(0);
  const sharingLiveRef = useRef(false);
  const activeJourneyIdRef = useRef(null);
  const pendingLocationRef = useRef(null);

  // Development-only GPS simulator state
  const [devPanelOpen, setDevPanelOpen] = useState(false);
  const [devOrganizerGpsMode, setDevOrganizerGpsMode] = useState('REAL'); // REAL | WITHIN | OUTSIDE | UNAVAILABLE
  const [devSimPlaying, setDevSimPlaying] = useState(false);
  const [devPoorAccuracy, setDevPoorAccuracy] = useState(false);
  const [devPeerOverlay, setDevPeerOverlay] = useState(false);
  const devProgressRef = useRef(0);
  const devTimerRef = useRef(null);

  const loadPendingConnections = useCallback(async () => {
    if (!isVerified) {
      setConnections([]);
      return;
    }
    try {
      const data = await connectionApi.list('PENDING');
      setConnections(data.connections || []);
    } catch {
      setConnections([]);
    }
  }, [isVerified]);

  const loadGroupJourney = useCallback(async () => {
    if (!isVerified || !activeGroup?._id) {
      setJourney(null);
      return;
    }
    try {
      const data = await journeyApi.getByGroup(activeGroup._id);
      setJourney(data?.journey || null);
    } catch {
      setJourney(null);
    }
  }, [isVerified, activeGroup?._id]);

  useEffect(() => {
    loadPendingConnections();
  }, [loadPendingConnections, activeGroup?._id, activeRequest?._id]);

  useEffect(() => {
    loadGroupJourney();
  }, [loadGroupJourney, activeGroup?.status, activeGroup?.journeyId]);

  useEffect(() => {
    setUnreadCount(0);
    setChatOpen(false);
  }, [activeGroup?._id]);

  // Keep pending requests fresh while on My Group tab
  useEffect(() => {
    if (!isVerified) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadPendingConnections();
      }
    }, 6000);
    return () => window.clearInterval(timer);
  }, [isVerified, loadPendingConnections]);

  const pushLiveLocation = useCallback(async (journeyId, coordinates) => {
    if (!sharingLiveRef.current || !journeyId || pendingLocationRef.current) return;
    setMyLiveCoords(coordinates);
    const update = journeyApi.updateLocation(journeyId, { coordinates });
    pendingLocationRef.current = update;
    try {
      await update;
    } catch {
      // A fresh GPS update will retry while sharing remains on.
    } finally {
      if (pendingLocationRef.current === update) pendingLocationRef.current = null;
    }
  }, []);

  const stopLiveSharing = useCallback(
    async (targetJourneyId = journey?._id) => {
      sharingLiveRef.current = false;
      if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
      if (devTimerRef.current) {
        window.clearInterval(devTimerRef.current);
        devTimerRef.current = null;
      }
      setDevSimPlaying(false);
      setSharingLive(false);
      setMyLiveCoords(null);

      if (targetJourneyId) {
        await pendingLocationRef.current?.catch(() => {});
        await journeyApi.stopLocation(targetJourneyId);
      }
    },
    [journey?._id]
  );

  // Stop sharing cleanly when journey ends or group leaves ACTIVE state
  useEffect(() => {
    if (journey?.status !== 'IN_PROGRESS') return undefined;
    const timer = window.setInterval(() => {
      setJourney((current) => current?.memberLocations?.length
        ? { ...current, memberLocations: current.memberLocations.filter((location) =>
            Date.now() - new Date(location.updatedAt).getTime() < 60_000
          ) }
        : current);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [journey?.status]);

  useEffect(() => {
    if (sharingLive && (!activeGroup?._id || journey?.status !== 'IN_PROGRESS' || journey?._id !== activeJourneyIdRef.current)) {
      stopLiveSharing(activeJourneyIdRef.current).catch(() => {});
    }
  }, [activeGroup?._id, journey?._id, journey?.status, sharingLive, stopLiveSharing]);

  // Cleanup browser watchPosition / simulator timers and stop sharing on unmount
  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
      if (devTimerRef.current) {
        window.clearInterval(devTimerRef.current);
        devTimerRef.current = null;
      }
      if (sharingLiveRef.current && activeJourneyIdRef.current) {
        const jId = activeJourneyIdRef.current;
        sharingLiveRef.current = false;
        Promise.resolve(pendingLocationRef.current).catch(() => {})
          .then(() => journeyApi.stopLocation(jId)).catch(() => {});
      }
    };
  }, []);

  // Subscribe to real-time chat unread counts and live journey socket events
  useEffect(() => {
    if (!socket || !activeGroup?._id) return undefined;

    const handleChatMessage = (msg) => {
      if (!msg || String(msg.groupId) !== String(activeGroup._id)) return;
      const senderId = getId(msg.senderId);
      const isMine = Boolean(user?.id) && senderId === String(user.id);
      if (!chatOpen && !isMine) {
        setUnreadCount((prev) => prev + 1);
      }
    };

    const handleLocationUpdated = (evt) => {
      if (!evt || String(evt.groupId) !== String(activeGroup._id)) return;
      setJourney((prev) => {
        if (!prev || String(prev._id) !== String(evt.journeyId)) return prev;
        const currentList = Array.isArray(prev.memberLocations) ? [...prev.memberLocations] : [];
        const withoutUser = currentList.filter(
          (item) => getId(item.userId) !== String(evt.userId)
        );
        if (evt.sharing === false || !Array.isArray(evt.coordinates)) {
          return { ...prev, memberLocations: withoutUser };
        }
        return {
          ...prev,
          memberLocations: [
            ...withoutUser,
            {
              userId: evt.userId,
              userName: evt.userName || 'Rider',
              coordinates: evt.coordinates,
              updatedAt: evt.updatedAt || new Date().toISOString(),
            },
          ],
        };
      });
    };

    const handleJourneyLifecycle = () => {
      loadGroupJourney();
      onGroupChanged?.();
    };

    socket.on('chat:message', handleChatMessage);
    socket.on('journey:location_updated', handleLocationUpdated);
    socket.on('journey:started', handleJourneyLifecycle);
    socket.on('journey:completed', handleJourneyLifecycle);
    socket.on('journey:cancelled', handleJourneyLifecycle);

    return () => {
      socket.off('chat:message', handleChatMessage);
      socket.off('journey:location_updated', handleLocationUpdated);
      socket.off('journey:started', handleJourneyLifecycle);
      socket.off('journey:completed', handleJourneyLifecycle);
      socket.off('journey:cancelled', handleJourneyLifecycle);
    };
  }, [socket, activeGroup?._id, user?.id, chatOpen, loadGroupJourney, onGroupChanged]);

  const toggleLiveSharing = async () => {
    if (!journey?._id || journey.status !== 'IN_PROGRESS') return;

    if (sharingLive) {
      try {
        await stopLiveSharing(journey._id);
        showToast({ type: 'info', title: 'Live location stopped' });
      } catch {
        showToast({
          type: 'error',
          title: 'GPS stopped on this device',
          message: 'The last position may appear for up to one minute while offline.',
        });
      }
      return;
    }

    setGpsError('');
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsError('Browser GPS is unavailable. Try the Dev Simulator in development mode.');
      return;
    }

    activeJourneyIdRef.current = journey._id;
    sharingLiveRef.current = true;
    setSharingLive(true);
    lastEmitAtRef.current = 0;

    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        if (!sharingLiveRef.current) return;
        setGpsError('');
        const nextCoords = [pos.coords.longitude, pos.coords.latitude];
        setMyLiveCoords(nextCoords);
        const now = Date.now();
        if (now - lastEmitAtRef.current >= 3000) {
          lastEmitAtRef.current = now;
          pushLiveLocation(journey._id, nextCoords);
        }
      },
      (err) => {
        setGpsError(err?.message || 'Unable to read GPS location.');
        stopLiveSharing(journey._id).catch(() => {});
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 }
    );
  };

  // Development-only simulator helper
  const getSimulatedCoordinates = useCallback(
    (mode) => {
      const pickup = extractLngLat(activeGroup?.pickupLocation);
      if (!pickup || mode === 'UNAVAILABLE') return null;
      if (mode === 'WITHIN') {
        // ~180m offset from pickup
        return [pickup[0] + 0.0012, pickup[1] + 0.001];
      }
      if (mode === 'OUTSIDE') {
        // ~2.4km offset from pickup
        return [pickup[0] + 0.018, pickup[1] + 0.015];
      }
      return null;
    },
    [activeGroup?.pickupLocation]
  );

  // Development-only route movement loop
  useEffect(() => {
    if (!import.meta.env.DEV || !devSimPlaying || journey?.status !== 'IN_PROGRESS') {
      return undefined;
    }

    const pickup = extractLngLat(activeGroup?.pickupLocation);
    const dest = extractLngLat(activeGroup?.destination);
    if (!pickup || !dest) return undefined;

    const emitStep = () => {
      const t = devProgressRef.current;
      let lng = pickup[0] + (dest[0] - pickup[0]) * t;
      let lat = pickup[1] + (dest[1] - pickup[1]) * t;

      if (devPoorAccuracy) {
        lng += (Math.random() - 0.5) * 0.003;
        lat += (Math.random() - 0.5) * 0.003;
      }

      pushLiveLocation(journey._id, [Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
      devProgressRef.current = t >= 1 ? 0 : Number((t + 0.12).toFixed(2));
    };

    emitStep();
    devTimerRef.current = window.setInterval(emitStep, 2200);

    return () => {
      if (devTimerRef.current) {
        window.clearInterval(devTimerRef.current);
        devTimerRef.current = null;
      }
    };
  }, [
    devSimPlaying,
    devPoorAccuracy,
    journey?._id,
    journey?.status,
    activeGroup?.pickupLocation,
    activeGroup?.destination,
    pushLiveLocation,
  ]);

  const organizerId = getId(activeGroup?.createdBy);
  const isOrganizer = Boolean(user?.id) && Boolean(organizerId) && organizerId === String(user.id);
  const isJourneyActive =
    activeGroup?.status === 'ACTIVE' && journey?.status === 'IN_PROGRESS';

  // Combine real member locations with optional dev-only simulated peer markers
  const mapLocations = useMemo(() => {
    const base = Array.isArray(journey?.memberLocations) ? [...journey.memberLocations] : [];
    if (import.meta.env.DEV && devPeerOverlay && isJourneyActive) {
      const p = extractLngLat(activeGroup?.pickupLocation);
      const d = extractLngLat(activeGroup?.destination);
      if (p && d) {
        base.push({
          userId: 'dev-sim-peer-1',
          userName: 'Sim Rider',
          coordinates: [
            Number(((p[0] + d[0]) / 2 + 0.0018).toFixed(6)),
            Number(((p[1] + d[1]) / 2 - 0.0014).toFixed(6)),
          ],
          updatedAt: new Date().toISOString(),
        });
      }
    }
    return base;
  }, [
    journey?.memberLocations,
    devPeerOverlay,
    isJourneyActive,
    activeGroup?.pickupLocation,
    activeGroup?.destination,
  ]);

  const handleMessagesRead = useCallback(() => {
    setUnreadCount(0);
  }, []);

  const handleDecision = async (connId, decision) => {
    setBusy(true);
    try {
      if (decision === 'accept') {
        const res = await connectionApi.accept(connId);
        showToast({
          type: 'success',
          title: res?.merged ? 'Group formed!' : 'Connection accepted',
          message: res?.merged ? 'You are now in an active group.' : 'Waiting for other side.',
        });
      } else if (decision === 'decline') {
        await connectionApi.decline(connId);
        showToast({ type: 'info', title: 'Connection declined' });
      } else {
        await connectionApi.cancel(connId);
        showToast({ type: 'info', title: 'Request cancelled' });
      }
      await Promise.all([onGroupChanged(), loadPendingConnections()]);
    } catch (error) {
      showToast({ type: 'error', title: 'Action failed', message: error.message });
    } finally {
      setBusy(false);
    }
  };

  if (!isVerified) {
    return (
      <EmptyState
        icon={<Users className="h-6 w-6" />}
        title="Sign in to view My Group"
        description="Guests can browse open groups on Home. Sign in to join a group, chat, and coordinate pickups."
        action={
          <Button
            onClick={() =>
              openAuthModal({
                reason: 'Sign in to access your group and chat.',
              })
            }
          >
            Sign In
          </Button>
        }
      />
    );
  }

  const renderConnectionsCard = () => {
    if (connections.length === 0) return null;

    return (
      <Card className="border-emerald-200 bg-emerald-50/50">
        <h2 className="mb-2.5 text-sm font-bold text-[#0b1f16]">
          Pending Requests ({connections.length})
        </h2>
        <div className="space-y-2">
          {connections.map((conn) => {
            const isInitiator = getId(conn.requesterId) === user?.id;
            let needsMyAccept = false;
            if (conn.connectionType === 'GROUP_TO_GROUP' && activeGroup?._id) {
              const isSource = getId(conn.sourceGroupId) === getId(activeGroup._id);
              needsMyAccept = isSource ? !conn.requesterAccepted : !conn.groupAccepted;
            } else {
              const isGroupSide =
                Boolean(activeGroup?._id) && getId(conn.travelGroupId) === getId(activeGroup._id);
              needsMyAccept = isGroupSide
                ? !conn.groupAccepted
                : isInitiator
                  ? !conn.requesterAccepted
                  : !conn.groupAccepted;
            }

            const isPeer = conn.connectionType === 'REQUEST_TO_REQUEST';
            const isSuggestion = conn.direction === 'MATCH_SUGGESTION';
            const routeSource = isPeer
              ? isInitiator
                ? conn.targetRequestId
                : conn.travelRequestId
              : isInitiator && conn.travelGroupId
                ? conn.travelGroupId
                : conn.travelRequestId || conn.travelGroupId;

            const routeText = `${routeSource?.pickupLocation?.address || ''} → ${
              routeSource?.destination?.address || 'Compatible ride'
            }`;

            const label =
              conn.connectionType === 'GROUP_TO_GROUP'
                ? 'Compatible group merge suggestion'
                : isSuggestion && isInitiator && !activeGroup
                  ? `Suggested open group · ${routeText}`
                  : isInitiator && !activeGroup
                    ? `Your join request · ${routeText}`
                    : `${conn.requesterId?.name || 'Traveler'} · ${routeText}`;

            return (
              <div
                key={conn._id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-200/70 bg-white p-3"
              >
                <div className="min-w-0 flex-1 text-xs">
                  <div className="mb-1 flex items-center gap-1.5">
                    <Badge tone={needsMyAccept ? 'green' : 'slate'}>
                      {isSuggestion && needsMyAccept
                        ? 'Suggested match'
                        : needsMyAccept
                          ? 'Action needed'
                          : 'Waiting for reply'}
                    </Badge>
                    {routeSource?.passengerCount && (
                      <span className="text-[11px] text-slate-500">
                        {routeSource.passengerCount}{' '}
                        {routeSource.passengerCount === 1 ? 'seat' : 'seats'}
                      </span>
                    )}
                  </div>
                  <p className="break-words font-bold text-[#0b1f16]">{label}</p>
                  {routeSource?.expectedDeparture && (
                    <p className="text-slate-500">
                      Start {formatTime(routeSource.expectedDeparture)}
                    </p>
                  )}
                  {(routeSource?.pickupNote || conn.travelRequestId?.pickupNote) && (
                    <p className="mt-1 rounded-xl bg-[#f2f7f4] px-2 py-1 text-[11px] font-medium text-emerald-900">
                      Note: “{routeSource?.pickupNote || conn.travelRequestId?.pickupNote}”
                    </p>
                  )}
                </div>

                <div className="flex gap-1.5">
                  {needsMyAccept ? (
                    <>
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => handleDecision(conn._id, 'accept')}
                      >
                        <Check className="h-3.5 w-3.5" />
                        Accept
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => handleDecision(conn._id, 'decline')}
                      >
                        <X className="h-3.5 w-3.5" />
                        Decline
                      </Button>
                    </>
                  ) : isInitiator ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => handleDecision(conn._id, 'cancel')}
                    >
                      Cancel
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </Card>
    );
  };

  if (!activeGroup) {
    if (connections.length > 0 || activeRequest?.status === 'SEARCHING') {
      return (
        <div className="space-y-4">
          {renderConnectionsCard()}

          {activeRequest?.status === 'SEARCHING' && (
            <Card className="p-5">
              <Badge tone="green">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-600" />
                Searching · Not grouped yet
              </Badge>
              <h1 className="mt-3 break-words text-base font-extrabold text-[#0b1f16]">
                {activeRequest.pickupLocation?.address} → {activeRequest.destination?.address}
              </h1>
              <p className="mt-1 text-xs text-slate-500">
                Start {formatTime(activeRequest.expectedDeparture)} ·{' '}
                {activeRequest.passengerCount}{' '}
                {activeRequest.passengerCount === 1 ? 'passenger' : 'passengers'}
              </p>
              <p className="mt-2 text-xs text-slate-600">
                A group forms once both travelers accept, or you can open your own group from Matching Results.
              </p>
              <Button className="mt-4 w-full sm:w-auto" onClick={() => onNavigate('matching')}>
                <Search className="h-4 w-4" />
                View Matching Results
              </Button>
            </Card>
          )}
        </div>
      );
    }

    return (
      <EmptyState
        icon={<Users className="h-6 w-6" />}
        title="Not in a group yet"
        description="Search for compatible groups on Home or check Matching Results for pending requests."
        action={<Button onClick={() => onNavigate('home')}>Find a ride share</Button>}
      />
    );
  }

  const activeMembers = (activeGroup.members || []).filter((m) => m.status === 'ACTIVE');
  const totalPassengers = activeMembers.reduce((sum, m) => sum + (m.passengerCount || 1), 0);
  const openSlots = Math.max(0, (activeGroup.maxMembers || 4) - totalPassengers);

  const canReopenMatching =
    isOrganizer &&
    activeGroup.status === 'READY' &&
    (!activeGroup.matchingWindowEndsAt ||
      new Date(activeGroup.matchingWindowEndsAt).getTime() > Date.now());

  const handleLeave = async () => {
    setBusy(true);
    try {
      await stopLiveSharing();
      await groupApi.leave(activeGroup._id, false);
      showToast({ type: 'info', title: 'Left the group' });
      await onGroupChanged();
      onNavigate('home');
    } catch (error) {
      showToast({ type: 'error', title: 'Could not leave group', message: error.message });
    } finally {
      setBusy(false);
    }
  };

  const handleReopenMatching = async (groupId = activeGroup._id) => {
    setBusy(true);
    try {
      await groupApi.reopenMatching(groupId);
      showToast({
        type: 'info',
        title: 'Matching reopened',
        message: 'Other riders can discover and join your group again.',
      });
      await Promise.all([onGroupChanged(), loadPendingConnections()]);
    } catch (error) {
      showToast({ type: 'error', title: 'Could not reopen matching', message: error.message });
    } finally {
      setBusy(false);
    }
  };

  const handleCloseMatching = async () => {
    const targetGroupId = activeGroup._id;
    setBusy(true);
    try {
      await groupApi.closeMatching(targetGroupId);
      showToast({
        type: 'success',
        title: 'Matching closed',
        message: 'Group is ready for journey.',
        actionLabel: 'Undo',
        onAction: () => handleReopenMatching(targetGroupId),
        durationMs: 8000,
      });
      await onGroupChanged();
    } catch (error) {
      showToast({ type: 'error', title: 'Action failed', message: error.message });
    } finally {
      setBusy(false);
    }
  };

  const handleCheckInPickup = async (forcedCoords = null) => {
    setCheckingIn(true);
    try {
      const coords = forcedCoords || (await getBrowserCoordinates());
      if (!coords) {
        showToast({
          type: 'error',
          title: 'GPS location unavailable',
          message: 'Enable location permissions to check in near pickup.',
        });
        return;
      }
      const res = await groupApi.checkIn(activeGroup._id, coords);
      showToast({
        type: 'success',
        title: res?.withinGeofence ? 'Checked in near pickup' : 'Location updated',
        message: `${res?.distanceMeters ?? 0} m from pickup point.`,
      });
      await onGroupChanged();
    } catch (error) {
      showToast({ type: 'error', title: 'Check-in failed', message: error.message });
    } finally {
      setCheckingIn(false);
    }
  };

  const handleStartJourneyAttempt = async () => {
    setStartingJourney(true);
    try {
      let coords = null;
      if (import.meta.env.DEV && devOrganizerGpsMode !== 'REAL') {
        coords = getSimulatedCoordinates(devOrganizerGpsMode);
      } else {
        coords = await getBrowserCoordinates();
      }

      const res = await journeyApi.start({
        groupId: activeGroup._id,
        coordinates: coords,
      });

      if (res?.started) {
        setWarningCheckResult(null);
        setPendingStartCoords(null);
        setJourney(res.journey);
        showToast({ type: 'success', title: 'Journey started!' });
        await onGroupChanged();
        return;
      }

      if (res?.requiresConfirmation) {
        setPendingStartCoords(coords);
        setWarningCheckResult(res);
      }
    } catch (error) {
      showToast({ type: 'error', title: 'Could not start journey', message: error.message });
    } finally {
      setStartingJourney(false);
    }
  };

  const handleConfirmStartAnyway = async () => {
    setStartingJourney(true);
    try {
      const res = await journeyApi.start({
        groupId: activeGroup._id,
        coordinates: pendingStartCoords,
        pickupConfirmed: true,
        confirmWarnings: true,
      });
      setWarningCheckResult(null);
      setPendingStartCoords(null);
      if (!res?.started) throw new Error('The journey did not start. Check pickup status and try again.');
      if (res.journey) setJourney(res.journey);
      showToast({ type: 'success', title: 'Journey started!' });
      await onGroupChanged();
    } catch (error) {
      showToast({ type: 'error', title: 'Could not start journey', message: error.message });
    } finally {
      setStartingJourney(false);
    }
  };

  const handleCompleteJourney = async () => {
    if (!journey?._id) return;
    setBusy(true);
    try {
      await stopLiveSharing(journey._id);
      await journeyApi.complete(journey._id);
      showToast({ type: 'success', title: 'Journey completed!' });
      await Promise.all([loadGroupJourney(), onGroupChanged()]);
    } catch (error) {
      showToast({ type: 'error', title: 'Could not complete journey', message: error.message });
    } finally {
      setBusy(false);
    }
  };

  const handleCancelJourney = async () => {
    if (!journey?._id) return;
    setBusy(true);
    try {
      await stopLiveSharing(journey._id);
      await journeyApi.cancel(journey._id);
      showToast({ type: 'info', title: 'Journey cancelled' });
      await Promise.all([loadGroupJourney(), onGroupChanged()]);
    } catch (error) {
      showToast({ type: 'error', title: 'Could not cancel journey', message: error.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 pb-16">
      {/* Main Group / Journey Overview Card */}
      <Card className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={activeGroup.status === 'ACTIVE' ? 'emerald' : 'green'}>
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  activeGroup.status === 'ACTIVE' ? 'animate-pulse bg-white' : 'bg-emerald-600'
                }`}
              />
              {activeGroup.status === 'ACTIVE' ? 'IN PROGRESS' : activeGroup.status}
            </Badge>
            {isOrganizer && (
              <Badge tone="slate">
                <Crown className="h-3 w-3 text-amber-600" />
                Organizer
              </Badge>
            )}
          </div>
          <span className="text-xs font-semibold text-slate-500">
            {totalPassengers} of {activeGroup.maxMembers} seats
          </span>
        </div>

        <h1 className="mt-3 break-words text-lg font-extrabold text-[#0b1f16]">
          {activeGroup.pickupLocation?.address} → {activeGroup.destination?.address}
        </h1>
        <p className="mt-0.5 text-xs text-slate-500">
          Start {formatTime(activeGroup.expectedDeparture)}
          {journey?.startMethod ? ` · Started via ${journey.startMethod}` : ''}
        </p>

        {/* Visual seat circle bar */}
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {activeMembers.map((member, index) => {
            const profile = member.userId || {};
            const uid = String(profile._id || member.userId);
            const initial = (profile.name || 'U')[0].toUpperCase();
            const isEven = index % 2 === 0;
            const memberIsHost = uid === organizerId;
            return (
              <div key={`pill-${uid}`} className="flex flex-col items-center gap-1">
                <span
                  className={`relative flex h-11 w-11 items-center justify-center rounded-full text-sm font-bold text-white ${
                    isEven ? 'bg-emerald-600' : 'bg-[#0b1f16]'
                  }`}
                >
                  {initial}
                  {memberIsHost && (
                    <span
                      title="Organizer"
                      className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-amber-400 text-[#0b1f16] ring-2 ring-white"
                    >
                      <Crown className="h-2.5 w-2.5" />
                    </span>
                  )}
                </span>
                <span className="max-w-[60px] truncate text-[11px] font-semibold text-[#0b1f16]">
                  {(profile.name || 'Rider').split(' ')[0]}
                </span>
              </div>
            );
          })}
          {Array.from({ length: Math.min(openSlots, 4) }).map((_, idx) => (
            <div key={`open-${idx}`} className="flex flex-col items-center gap-1">
              <span className="flex h-11 w-11 items-center justify-center rounded-full border-2 border-dashed border-emerald-950/20 bg-[#f6faf7] text-[10px] font-medium text-slate-400" />
              <span className="text-[11px] text-slate-500">Open</span>
            </div>
          ))}
        </div>

        {/* Non-organizer lifecycle guidance */}
        {!isOrganizer && activeGroup.status !== 'ACTIVE' && (
          <div className="mt-4 rounded-2xl bg-[#f2f7f4] px-3 py-2 text-xs font-medium text-emerald-900">
            {activeGroup.status === 'FORMING'
              ? 'Waiting for the group organizer to close matching once everyone has joined.'
              : 'Matching is closed. Check in at pickup so the organizer sees you are nearby.'}
          </div>
        )}

        {/* Lifecycle Action Row */}
        <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
          {isOrganizer && activeGroup.status === 'FORMING' && (
            <Button size="sm" variant="outline" loading={busy} onClick={handleCloseMatching}>
              <Lock className="h-3.5 w-3.5" />
              Close matching
            </Button>
          )}

          {canReopenMatching && (
            <Button
              size="sm"
              variant="outline"
              loading={busy}
              onClick={() => handleReopenMatching(activeGroup._id)}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reopen matching
            </Button>
          )}

          {activeGroup.status === 'READY' && (
            <Button
              size="sm"
              variant="secondary"
              loading={checkingIn}
              onClick={() => handleCheckInPickup()}
            >
              <MapPin className="h-3.5 w-3.5" />
              Check in at pickup
            </Button>
          )}

          {isOrganizer && activeGroup.status === 'READY' && (
            <Button
              size="sm"
              loading={startingJourney}
              onClick={handleStartJourneyAttempt}
            >
              <Navigation className="h-3.5 w-3.5" />
              Start Journey
            </Button>
          )}

          {isJourneyActive && (
            <>
              <Button size="sm" variant="outline" onClick={() => setShareOpen(true)}>
                <Share2 className="h-3.5 w-3.5" />
                Share trip
              </Button>
              <Button size="sm" variant="danger" onClick={() => setSosOpen(true)}>
                <ShieldAlert className="h-3.5 w-3.5" />
                SOS
              </Button>
            </>
          )}

          {isOrganizer && isJourneyActive && (
            <>
              <Button size="sm" loading={busy} onClick={handleCompleteJourney}>
                <CheckCircle2 className="h-3.5 w-3.5" />
                Complete trip
              </Button>
              <Button size="sm" variant="outline" loading={busy} onClick={handleCancelJourney}>
                Cancel trip
              </Button>
            </>
          )}

          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setChatOpen(true);
              setUnreadCount(0);
            }}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            Chat
            {unreadCount > 0 && (
              <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-600 px-1 text-[10px] font-extrabold text-white">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            )}
          </Button>

          {activeGroup.status !== 'ACTIVE' && (
            <Button size="sm" variant="danger" loading={busy} onClick={handleLeave}>
              <LogOut className="h-3.5 w-3.5" />
              Leave group
            </Button>
          )}
        </div>
      </Card>

      {/* Live Map & Privacy Location Sharing Card (visible once READY or ACTIVE) */}
      {(activeGroup.status === 'READY' || isJourneyActive) && (
        <Card className="p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[#0b1f16]">Live Route & Map</h2>
              <p className="text-[11px] text-slate-500">
                {isJourneyActive
                  ? 'Live sharing is optional and off by default.'
                  : 'Route preview before departure.'}
              </p>
            </div>

            {isJourneyActive && (
              <button
                type="button"
                onClick={toggleLiveSharing}
                className={`inline-flex items-center gap-2 rounded-2xl border px-3 py-1.5 text-xs font-bold transition ${
                  sharingLive
                    ? 'border-emerald-600 bg-emerald-600 text-white shadow-xs'
                    : 'border-emerald-200 bg-[#f2f7f4] text-[#0b1f16] hover:bg-emerald-50'
                }`}
              >
                <Radio className={`h-3.5 w-3.5 ${sharingLive ? 'animate-pulse' : ''}`} />
                {sharingLive ? 'Sharing live · Tap to stop' : 'Share live location'}
              </button>
            )}
          </div>

          {gpsError && (
            <div className="mb-3 flex items-center gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{gpsError}</span>
            </div>
          )}

          <LiveJourneyMap
            pickupLocation={activeGroup.pickupLocation}
            destination={activeGroup.destination}
            memberLocations={mapLocations}
            journeyStatus={journey?.status || activeGroup.status}
            currentUserId={user?.id}
            heightClass="h-64 sm:h-72"
          />

          {/* Dev-Only Movement & GPS Condition Simulator (tree-shaken in production builds) */}
          {import.meta.env.DEV && (
            <div className="mt-3 rounded-2xl border border-dashed border-emerald-950/20 bg-[#f6faf7] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-900">
                  <FlaskConical className="h-3.5 w-3.5" />
                  Dev GPS Simulator (DEV only)
                </span>
                <button
                  type="button"
                  onClick={() => setDevPanelOpen((v) => !v)}
                  className="text-[11px] font-bold text-emerald-700 hover:underline"
                >
                  {devPanelOpen ? 'Hide tools' : 'Open tools'}
                </button>
              </div>

              {devPanelOpen && (
                <div className="mt-3 space-y-3 border-t border-emerald-950/10 pt-3 text-xs">
                  {activeGroup.status === 'READY' && (
                    <div className="space-y-2">
                      <p className="font-bold text-[#0b1f16]">Pre-start GPS test mode:</p>
                      <div className="flex flex-wrap gap-1.5">
                        {[
                          { id: 'REAL', label: 'Real GPS' },
                          { id: 'WITHIN', label: 'Within 1 km' },
                          { id: 'OUTSIDE', label: 'Outside 1 km (2.4 km)' },
                          { id: 'UNAVAILABLE', label: 'GPS Unavailable' },
                        ].map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setDevOrganizerGpsMode(opt.id)}
                            className={`rounded-xl px-2.5 py-1 text-[11px] font-semibold ${
                              devOrganizerGpsMode === opt.id
                                ? 'bg-emerald-600 text-white'
                                : 'bg-white text-slate-600 ring-1 ring-emerald-950/10'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                      <div className="flex flex-wrap gap-2 pt-1">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleCheckInPickup(getSimulatedCoordinates('WITHIN'))}
                        >
                          Sim check-in (Within 1 km)
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleCheckInPickup(getSimulatedCoordinates('OUTSIDE'))}
                        >
                          Sim check-in (Outside 1 km)
                        </Button>
                      </div>
                    </div>
                  )}

                  {isJourneyActive && (
                    <div className="space-y-2">
                      <p className="font-bold text-[#0b1f16]">Active trip movement simulation:</p>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant={devSimPlaying ? 'danger' : 'secondary'}
                          onClick={() => {
                            if (devSimPlaying) {
                              stopLiveSharing(journey._id).catch(() => {});
                            } else {
                              if (watchIdRef.current !== null) {
                                navigator.geolocation.clearWatch(watchIdRef.current);
                                watchIdRef.current = null;
                              }
                              activeJourneyIdRef.current = journey._id;
                              sharingLiveRef.current = true;
                              setDevSimPlaying(true);
                              setSharingLive(true);
                            }
                          }}
                        >
                          {devSimPlaying ? (
                            <>
                              <Square className="h-3.5 w-3.5" />
                              Stop route simulation
                            </>
                          ) : (
                            <>
                              <Play className="h-3.5 w-3.5" />
                              Simulate moving along route
                            </>
                          )}
                        </Button>

                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => stopLiveSharing(journey._id)}
                        >
                          Sim GPS loss / stop
                        </Button>
                      </div>

                      <div className="flex flex-wrap gap-4 pt-1 text-[11px] font-semibold text-slate-700">
                        <label className="flex cursor-pointer items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={devPoorAccuracy}
                            onChange={(e) => setDevPoorAccuracy(e.target.checked)}
                            className="accent-emerald-600"
                          />
                          Simulate poor GPS jitter
                        </label>
                        <label className="flex cursor-pointer items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={devPeerOverlay}
                            onChange={(e) => setDevPeerOverlay(e.target.checked)}
                            className="accent-emerald-600"
                          />
                          Preview extra rider marker
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </Card>
      )}

      {/* Incoming Connection Requests */}
      {renderConnectionsCard()}

      {/* Riders List */}
      <Card>
        <h2 className="mb-3 text-sm font-bold text-[#0b1f16]">
          Riders ({activeMembers.length})
        </h2>
        <div className="divide-y divide-slate-100">
          {activeMembers.map((member, index) => {
            const profile = member.userId || {};
            const uid = String(profile._id || member.userId);
            const isEven = index % 2 === 0;
            const memberIsHost = uid === organizerId;
            return (
              <div
                key={uid}
                className="flex items-center justify-between py-2.5 first:pt-0 last:pb-0"
              >
                <div className="flex items-center gap-3">
                  <div
                    className={`flex h-10 w-10 items-center justify-center rounded-full text-xs font-bold text-white ${
                      isEven ? 'bg-emerald-600' : 'bg-[#0b1f16]'
                    }`}
                  >
                    {(profile.name || 'U')[0].toUpperCase()}
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5">
                      <p className="text-sm font-bold text-[#0b1f16]">
                        {profile.name || 'Verified traveler'}
                      </p>
                      {memberIsHost && (
                        <Badge tone="amber" className="px-2 py-0 text-[10px]">
                          Organizer
                        </Badge>
                      )}
                    </div>
                    <p className="text-[11px] font-semibold text-emerald-700">
                      Verified
                      {profile.affiliation ? ` · ${profile.affiliation}` : ''}
                    </p>
                  </div>
                </div>
                <Badge tone="slate">
                  {member.passengerCount || 1}{' '}
                  {(member.passengerCount || 1) === 1 ? 'seat' : 'seats'}
                </Badge>
              </div>
            );
          })}
        </div>
      </Card>

      {/* Dedicated Floating Chat Trigger with Unread Badge (Option A) */}
      <button
        type="button"
        onClick={() => {
          setChatOpen(true);
          setUnreadCount(0);
        }}
        className="fixed bottom-20 right-4 z-30 inline-flex items-center gap-2 rounded-full bg-emerald-600 px-4 py-3 text-sm font-bold text-white shadow-lg shadow-emerald-600/30 transition hover:bg-emerald-700 md:bottom-6 md:right-6"
        aria-label="Open group chat"
      >
        <MessageSquare className="h-4 w-4" />
        <span>Chat</span>
        {unreadCount > 0 && (
          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-white px-1.5 text-[11px] font-extrabold text-emerald-700">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {/* Slide-Up / Modal Group Chat Sheet */}
      <GroupChatSheet
        open={chatOpen}
        onClose={() => setChatOpen(false)}
        groupId={activeGroup._id}
        groupTitle={`${activeGroup.pickupLocation?.address || ''} → ${
          activeGroup.destination?.address || ''
        }`}
        memberCount={activeMembers.length}
        currentUserId={user?.id}
        onMessagesRead={handleMessagesRead}
      />

      {/* Start Journey Location Warning Modal */}
      <StartJourneyModal
        open={Boolean(warningCheckResult)}
        onClose={() => {
          setWarningCheckResult(null);
          setPendingStartCoords(null);
        }}
        checkResult={warningCheckResult}
        loading={startingJourney}
        onConfirmStart={handleConfirmStartAnyway}
      />

      {/* Share Trip Modal */}
      <ShareTripModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        group={activeGroup}
        journey={journey}
        totalPassengers={totalPassengers}
      />

      {/* SOS Safety Modal */}
      <SosModal
        open={sosOpen}
        onClose={() => setSosOpen(false)}
        journey={journey}
        latestCoordinates={myLiveCoords}
      />
    </div>
  );
}
