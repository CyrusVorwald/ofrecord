import { useActorNames } from "@/lib/tables";

export function ActorName({ id }: { id: string }) {
  return useActorNames()(id) ?? "Unknown";
}
