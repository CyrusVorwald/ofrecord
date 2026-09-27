import { textareaClasses } from "@ofrecord/ui/classes/textarea";
import { cn } from "cn";
import type * as React from "react";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return <textarea data-slot="textarea" className={cn(textareaClasses, className)} {...props} />;
}

export { Textarea };
