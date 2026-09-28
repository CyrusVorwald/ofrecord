import { useActorName } from "@/lib/tables";

export function ActorName({ id }: { id: string }) {
  return useActorName(id) ?? "Unknown";
}
