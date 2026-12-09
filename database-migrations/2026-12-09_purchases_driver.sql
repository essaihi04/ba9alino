-- Achats : chauffeur et matricule du véhicule de livraison (facultatifs)
ALTER TABLE public.purchases ADD COLUMN IF NOT EXISTS driver_name text;
ALTER TABLE public.purchases ADD COLUMN IF NOT EXISTS vehicle_plate text;

NOTIFY pgrst, 'reload schema';
