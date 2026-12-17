import { Tracking } from "./Tracking";

/** Suivi publicitaire: pages publiques seulement, jamais le dashboard (coûtant affiché). */
export default function VehiculeLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <Tracking />
    </>
  );
}
