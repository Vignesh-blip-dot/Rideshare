import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { connectionApi, groupApi, requestApi } from './api/endpoints';
import { AppShell } from './components/layout/AppShell';
import { AuthProvider, useAuth } from './context/AuthContext';
import { SocketProvider, useSocket } from './context/SocketContext';
import { ToastProvider, useToast } from './context/ToastContext';
import { AuthModal } from './features/auth/AuthModal';
import { ProfileView } from './features/auth/ProfileView';
import { MyGroupView } from './features/group/MyGroupView';
import { HomeView } from './features/home/HomeView';
import { SharedTripView } from './features/journey/SharedTripView';
import { MatchingResultsView } from './features/matching/MatchingResultsView';

function getId(val) {
  if (!val) return '';
  return String(val._id || val.id || val);
}

function connectionNeedsUserAction(conn, currentUserId, currentGroup) {
  if (!conn || conn.status !== 'PENDING') return false;
  if (conn.connectionType === 'GROUP_TO_GROUP' && currentGroup?._id) {
    const isSource = getId(conn.sourceGroupId) === getId(currentGroup._id);
    return isSource ? !conn.requesterAccepted : !conn.groupAccepted;
  }
  const isGroupSide =
    Boolean(currentGroup?._id) && getId(conn.travelGroupId) === getId(currentGroup._id);
  const isInitiator = getId(conn.requesterId) === String(currentUserId || '');
  if (isGroupSide) return !conn.groupAccepted;
  return isInitiator ? !conn.requesterAccepted : !conn.groupAccepted;
}

function RideshareApp() {
  const { user, isVerified, bootstrapping } = useAuth();
  const { socket, connected } = useSocket();
  const { showToast } = useToast();

  const [activeTab, setActiveTab] = useState('home'); // home | matching | group | profile
  const [activeRequest, setActiveRequest] = useState(null);
  const [activeGroup, setActiveGroup] = useState(null);
  const [pendingConnections, setPendingConnections] = useState([]);
  const seenEventsRef = useRef(new Set());

  const syncUserTravelState = useCallback(async () => {
    if (!isVerified) {
      setActiveRequest(null);
      setActiveGroup(null);
      setPendingConnections([]);
      return;
    }

    try {
      const [reqData, groupData, connData] = await Promise.all([
        requestApi.getActive().catch(() => ({ request: null })),
        groupApi.getMy().catch(() => ({ group: null })),
        connectionApi.list('PENDING').catch(() => ({ connections: [] })),
      ]);
      setActiveRequest(reqData.request || null);
      setActiveGroup(groupData.group || null);
      setPendingConnections(connData.connections || []);
    } catch {
      // Keep UI responsive even on transient errors
    }
  }, [isVerified]);

  const pendingRequestCount = useMemo(
    () =>
      pendingConnections.filter((conn) =>
        connectionNeedsUserAction(conn, user?.id, activeGroup)
      ).length,
    [pendingConnections, user?.id, activeGroup]
  );

  // Sync when tab switches or after auth bootstrap
  useEffect(() => {
    if (!bootstrapping) {
      syncUserTravelState();
    }
  }, [bootstrapping, activeTab, syncUserTravelState]);

  // Fallback polling when verified (faster if Socket.IO isn't connected yet)
  useEffect(() => {
    if (bootstrapping || !isVerified) {
      return undefined;
    }

    const intervalMs = connected ? 20000 : 7000;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        syncUserTravelState();
      }
    }, intervalMs);

    return () => clearInterval(timer);
  }, [bootstrapping, isVerified, connected, syncUserTravelState]);

  // Join the user's active group room whenever activeGroup updates
  useEffect(() => {
    if (socket && connected && activeGroup?._id) {
      const groupId = activeGroup._id;
      socket.emit('group:join', { groupId });
      return () => {
        if (socket.connected) socket.emit('group:leave', { groupId });
      };
    }
    return undefined;
  }, [socket, connected, activeGroup?._id]);

  // Real-time incoming request & acceptance notifications
  useEffect(() => {
    if (!socket) return undefined;

    const markSeen = (key) => {
      if (!key) return true;
      if (seenEventsRef.current.has(key)) return false;
      seenEventsRef.current.add(key);
      if (seenEventsRef.current.size > 100) {
        const first = seenEventsRef.current.values().next().value;
        seenEventsRef.current.delete(first);
      }
      return true;
    };

    const handleIncomingRequest = (payload = {}) => {
      const connId = getId(payload.connection);
      if (!markSeen(`req:${connId}`)) return;

      const who = payload.requesterName || 'A traveler';
      const route = payload.destinationAddress ? ` to ${payload.destinationAddress}` : '';
      const noteText = payload.pickupNote ? ` (“${payload.pickupNote}”)` : '';
      showToast({
        type: 'info',
        title: 'New ride request',
        message: `${who} wants to connect${route}${noteText}.`,
        actionLabel: 'Review',
        onAction: () => setActiveTab('group'),
        durationMs: 7000,
      });
      syncUserTravelState();
    };

    const handleMatchSuggestion = (payload = {}) => {
      const connId = getId(payload.connection);
      if (!markSeen(`sug:${connId}`)) return;

      showToast({
        type: 'info',
        title: 'Match found!',
        message: 'A compatible group or traveler is waiting for your approval.',
        actionLabel: 'View',
        onAction: () => setActiveTab('group'),
        durationMs: 7000,
      });
      syncUserTravelState();
    };

    const handleConnectionUpdated = (payload = {}) => {
      const conn = payload.connection || {};
      const eventKey = `upd:${getId(conn)}:${conn.status}:${Boolean(payload.merged)}:${Boolean(
        payload.awaitingOtherSide
      )}`;
      if (!markSeen(eventKey)) return;

      syncUserTravelState();

      // Don't double-notify the user who clicked Accept/Decline themselves
      if (payload.actorId && String(payload.actorId) === String(user?.id)) {
        return;
      }

      const actor = payload.actorName || 'A rider';
      if (payload.merged) {
        showToast({
          type: 'success',
          title: 'Request accepted!',
          message: `${actor} accepted. Your ride group is ready!`,
          actionLabel: 'Open Group',
          onAction: () => setActiveTab('group'),
          durationMs: 7000,
        });
      } else if (payload.awaitingOtherSide) {
        showToast({
          type: 'info',
          title: 'Match accepted by other side',
          message: `${actor} accepted — review to form the group.`,
          actionLabel: 'Review',
          onAction: () => setActiveTab('group'),
          durationMs: 7000,
        });
      } else if (payload.action === 'DECLINE' || conn.status === 'REJECTED') {
        showToast({
          type: 'info',
          title: 'Request declined',
          message: `${actor} declined the ride request.`,
        });
      }
    };

    const handleGroupUpdated = (payload = {}) => {
      syncUserTravelState();

      if (payload.actorId && String(payload.actorId) === String(user?.id)) {
        return;
      }

      const eventKey = `grp:${payload.groupId || ''}:${payload.reason || ''}:${
        payload.actorId || ''
      }:${Math.floor(Date.now() / 3000)}`;
      if (!markSeen(eventKey)) return;

      const actor = payload.actorName || 'A rider';
      if (payload.reason === 'MEMBER_LEFT') {
        showToast({
          type: 'info',
          title: 'Member left the group',
          message: `${actor} left your ride group.`,
          actionLabel: 'View',
          onAction: () => setActiveTab('group'),
          durationMs: 6500,
        });
      } else if (payload.reason === 'MATCHING_CLOSED') {
        showToast({
          type: 'info',
          title: 'Group matching closed',
          message: `${actor} marked the group ready to travel.`,
        });
      } else if (payload.reason === 'MATCHING_REOPENED') {
        showToast({
          type: 'info',
          title: 'Matching reopened',
          message: `${actor} reopened the group for new riders.`,
        });
      }
    };

    const handleJourneyStarted = (payload = {}) => {
      syncUserTravelState();
      const eventKey = `jstart:${payload.journey?._id || payload.groupId || ''}`;
      if (!markSeen(eventKey)) return;
      showToast({
        type: 'success',
        title: 'Journey started!',
        message: 'Your ride group is now on the move.',
        actionLabel: 'Open Group',
        onAction: () => setActiveTab('group'),
      });
    };

    const handleJourneyCompleted = (payload = {}) => {
      syncUserTravelState();
      const eventKey = `jdone:${payload.journey?._id || payload.groupId || ''}`;
      if (!markSeen(eventKey)) return;
      showToast({
        type: 'success',
        title: 'Journey completed',
        message: 'Live location sharing has stopped automatically.',
      });
    };

    const handleJourneyCancelled = (payload = {}) => {
      syncUserTravelState();
      const eventKey = `jcan:${payload.journey?._id || payload.groupId || ''}`;
      if (!markSeen(eventKey)) return;
      showToast({
        type: 'info',
        title: 'Journey cancelled',
        message: 'The organizer ended the active journey.',
      });
    };

    const handleJourneySos = (payload = {}) => {
      const eventKey = `jsos:${payload.message?._id || `${payload.journeyId}:${payload.userId}:${Math.floor(Date.now() / 3000)}`}`;
      if (!markSeen(eventKey)) return;
      const who = payload.senderName || 'A rider';
      const coords = Array.isArray(payload.coordinates)
        ? ` (${payload.coordinates[1].toFixed(4)}, ${payload.coordinates[0].toFixed(4)})`
        : '';
      showToast({
        type: 'error',
        title: `EMERGENCY SOS · ${who}`,
        message: `${who} requested urgent assistance${coords}.`,
        actionLabel: 'Open Group',
        onAction: () => setActiveTab('group'),
        durationMs: 12000,
      });
      syncUserTravelState();
    };

    socket.on('notification:connection_request', handleIncomingRequest);
    socket.on('notification:match_suggestion', handleMatchSuggestion);
    socket.on('notification:connection_updated', handleConnectionUpdated);
    socket.on('notification:group_updated', handleGroupUpdated);
    socket.on('journey:started', handleJourneyStarted);
    socket.on('journey:completed', handleJourneyCompleted);
    socket.on('journey:cancelled', handleJourneyCancelled);
    socket.on('journey:sos', handleJourneySos);

    return () => {
      socket.off('notification:connection_request', handleIncomingRequest);
      socket.off('notification:match_suggestion', handleMatchSuggestion);
      socket.off('notification:connection_updated', handleConnectionUpdated);
      socket.off('notification:group_updated', handleGroupUpdated);
      socket.off('journey:started', handleJourneyStarted);
      socket.off('journey:completed', handleJourneyCompleted);
      socket.off('journey:cancelled', handleJourneyCancelled);
      socket.off('journey:sos', handleJourneySos);
    };
  }, [socket, user?.id, showToast, syncUserTravelState]);

  return (
    <AppShell
      activeTab={activeTab}
      onNavigate={setActiveTab}
      hasActiveSearch={activeRequest?.status === 'SEARCHING'}
      hasActiveGroup={Boolean(activeGroup)}
      pendingRequestCount={pendingRequestCount}
      onReviewPending={() => setActiveTab('group')}
    >
      {activeTab === 'home' && (
        <HomeView
          activeRequest={activeRequest}
          activeGroup={activeGroup}
          onRequestChanged={syncUserTravelState}
          onNavigate={setActiveTab}
        />
      )}

      {activeTab === 'matching' && (
        <MatchingResultsView
          activeRequest={activeRequest}
          activeGroup={activeGroup}
          onRequestChanged={syncUserTravelState}
          onNavigate={setActiveTab}
        />
      )}

      {activeTab === 'group' && (
        <MyGroupView
          activeGroup={activeGroup}
          activeRequest={activeRequest}
          onGroupChanged={syncUserTravelState}
          onNavigate={setActiveTab}
        />
      )}

      {activeTab === 'profile' && (
        <ProfileView
          activeRequest={activeRequest}
          onRequestChanged={syncUserTravelState}
          onNavigate={setActiveTab}
        />
      )}

      <AuthModal />
    </AppShell>
  );
}

export default function App() {
  const [sharedTripToken, setSharedTripToken] = useState(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('trip') || '';
  });

  const handleExitSharedView = () => {
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('trip');
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
    setSharedTripToken('');
  };

  if (sharedTripToken) {
    return (
      <ToastProvider>
        <SharedTripView token={sharedTripToken} onExit={handleExitSharedView} />
      </ToastProvider>
    );
  }

  return (
    <ToastProvider>
      <AuthProvider>
        <SocketProvider>
          <RideshareApp />
        </SocketProvider>
      </AuthProvider>
    </ToastProvider>
  );
}
