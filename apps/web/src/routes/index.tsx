import { Button } from "@ofrecord/ui/components/button";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  return (
    <main className="flex min-h-svh p-6">
      <div className="flex min-w-0 max-w-md flex-col gap-4 text-sm leading-loose">
        <h1 className="font-medium">OfRecord</h1>
        <p>A system of record for reviews and approvals.</p>
        <Button className="mt-2">Continue</Button>
      </div>
    </main>
  );
}
