import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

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
  const insets = useSafeAreaInsets();
  const network = useNetworkStatus();
  const [rawCode, setRawCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isJoining, setIsJoining] = useState(false);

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
    setError(null);
    onClose();
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={handleClose}
    >
      <KeyboardAvoidingView
        className="flex-1 justify-end bg-black/50"
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View
          accessibilityViewIsModal
          style={{ paddingBottom: Math.max(insets.bottom, 16) }}
          className="gap-4 rounded-t-3xl border-t border-border bg-card px-5 pt-5"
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
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
