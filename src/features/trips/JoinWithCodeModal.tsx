import { useState } from 'react';
import { View } from 'react-native';

import { GlassSheet } from '@/components/GlassSheet';
import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { normalizeError } from '@/lib/errors';
import { joinTripByCode } from './tripsApi';
import { formatInviteCode, normalizeInviteCode, validateInviteCode } from './validation';

export interface JoinWithCodeModalProps {
  visible: boolean;
  onClose: () => void;
  onJoined: (tripId: string) => void;
}

export function JoinWithCodeModal({ visible, onClose, onJoined }: JoinWithCodeModalProps) {
  const network = useNetworkStatus();
  const [rawCode, setRawCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isJoining, setIsJoining] = useState(false);

  const isDirty = Boolean(rawCode.trim());

  async function handleJoin() {
    if (isJoining) return;
    const validationError = validateInviteCode(rawCode);
    if (validationError) {
      setError(validationError);
      return;
    }

    setError(null);
    setIsJoining(true);
    try {
      const result = await joinTripByCode(rawCode, network.isOffline);
      if (result.ok) {
        setRawCode('');
        setError(null);
        onJoined(result.tripId);
      } else {
        setError(result.message);
      }
    } catch (err) {
      setError(normalizeError(err, { isOffline: network.isOffline }).userMessage);
    } finally {
      setIsJoining(false);
    }
  }

  function handleClose() {
    if (isJoining) return;
    setRawCode('');
    setError(null);
    onClose();
  }

  return (
    <GlassSheet
      visible={visible}
      isDirty={isDirty}
      isBusy={isJoining}
      onClose={handleClose}
      panelClassName="gap-4"
    >
      <View className="gap-1">
        <Text variant="heading">Join with invite code</Text>
        <Text variant="muted">
          Enter the 8-character code shared by a trip admin (for example: ABCD-EFGH).
        </Text>
      </View>

      {network.isOffline ? (
        <StatusBanner
          tone="owed"
          title="You are offline"
          message="Reconnect to join a trip with a code."
        />
      ) : null}

      <Input
        label="Invite code"
        value={formatInviteCode(rawCode)}
        onChangeText={(val) => {
          setRawCode(normalizeInviteCode(val).slice(0, 8));
          if (error) setError(null);
        }}
        autoCapitalize="characters"
        autoCorrect={false}
        maxLength={9}
        placeholder="ABCD-EFGH"
        error={error}
        editable={!isJoining}
      />

      <View className="gap-2">
        <Button
          label={isJoining ? 'Joining...' : 'Join trip'}
          size="lg"
          loading={isJoining}
          disabled={network.isOffline}
          onPress={handleJoin}
        />
        <Button
          label="Cancel"
          variant="secondary"
          disabled={isJoining}
          onPress={handleClose}
        />
      </View>
    </GlassSheet>
  );
}
