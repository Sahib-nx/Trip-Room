import { useQuery } from '@tanstack/react-query';

import {
  fetchMyPrivateDetails,
  fetchMyProfile,
  profileQueryKeys,
} from './profileApi';

/**
 * Loads the authenticated user's profile from cache first, then refreshes.
 *
 * `isConfirmedMissing` is ONLY true when a real server response completed with
 * `data === null` and no error. Offline or failed requests never report missing
 * profile, preventing existing users from being pushed into onboarding.
 */
export function useMyProfile(userId: string | null) {
  const query = useQuery({
    queryKey: userId ? profileQueryKeys.profile(userId) : ['profile', 'none'],
    queryFn: ({ signal }) => fetchMyProfile(userId!, signal),
    enabled: Boolean(userId),
    staleTime: 60 * 1000,
  });

  const isConfirmedMissing =
    Boolean(userId) &&
    query.isSuccess &&
    query.data === null &&
    !query.isError;

  return {
    ...query,
    profile: query.data ?? null,
    isConfirmedMissing,
  };
}

export function useMyPrivateDetails(userId: string | null) {
  return useQuery({
    queryKey: userId
      ? profileQueryKeys.privateDetails(userId)
      : ['user_private_details', 'none'],
    queryFn: ({ signal }) => fetchMyPrivateDetails(userId!, signal),
    enabled: Boolean(userId),
    staleTime: 60 * 1000,
  });
}
