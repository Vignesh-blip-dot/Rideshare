import { createContext, useContext, useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { API_BASE_URL, ensureValidAccessToken, tokenStore } from '../api/client';
import { useAuth } from './AuthContext';

const SocketContext = createContext({ socket: null, connected: false });

export function SocketProvider({ children }) {
  const { isVerified, user } = useAuth();
  const [socket, setSocket] = useState(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const token = tokenStore.getAccessToken();
    if (!isVerified || !user?.id || !token) {
      setSocket(null);
      setConnected(false);
      return undefined;
    }

    const client = io(API_BASE_URL, {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1500,
      reconnectionDelayMax: 8000,
    });

    client.on('connect', () => {
      setConnected(true);
    });

    let disposed = false;
    const reconnectWithToken = async () => {
      try {
        const freshToken = await ensureValidAccessToken();
        if (!disposed && freshToken && tokenStore.getAccessToken() === freshToken) {
          client.auth = { token: freshToken };
          client.connect();
        }
      } catch {
        // REST remains available while the connection is offline.
      }
    };

    client.on('disconnect', (reason) => {
      setConnected(false);
      if (reason === 'io server disconnect') reconnectWithToken();
    });

    client.on('connect_error', async () => {
      setConnected(false);
      const freshToken = await ensureValidAccessToken();
      if (!disposed && freshToken && freshToken !== client.auth.token) {
        client.auth = { token: freshToken };
        client.connect();
      }
    });

    setSocket(client);

    return () => {
      disposed = true;
      client.removeAllListeners();
      client.disconnect();
      setSocket(null);
      setConnected(false);
    };
  }, [isVerified, user?.id]);

  return (
    <SocketContext.Provider value={{ socket, connected }}>
      {children}
    </SocketContext.Provider>
  );
}

export function useSocket() {
  return useContext(SocketContext);
}

