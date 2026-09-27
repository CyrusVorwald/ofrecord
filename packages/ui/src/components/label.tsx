import { labelClasses } from "@ofrecord/ui/classes/label";
import { cn } from "cn";
import type * as React from "react";

function Label({ className, ...props }: React.ComponentProps<"label">) {
  return <label data-slot="label" className={cn(labelClasses, className)} {...props} />;
}

export { Label };
