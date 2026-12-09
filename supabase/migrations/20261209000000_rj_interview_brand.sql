-- Default display name for newly created interviews. Existing names remain user-controlled.
ALTER TABLE public.interviews ALTER COLUMN "aiName" SET DEFAULT 'RJ Interview';
