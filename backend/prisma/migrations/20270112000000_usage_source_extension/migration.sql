-- Benefit credit progress read by the Cards browser extension from the issuer's own tracker page
ALTER TYPE "UsageSource" ADD VALUE IF NOT EXISTS 'EXTENSION';
