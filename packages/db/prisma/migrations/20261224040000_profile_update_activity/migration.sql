-- Allow activity logs to record user-initiated profile updates.
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'PROFILE_UPDATED';
