import { Input as InputPrimitive } from "@base-ui/react/input";
import { inputClasses } from "@ofrecord/ui/classes/input";
import { cn } from "cn";
import type * as React from "react";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(inputClasses, className)}
      {...props}
    />
  );
}

export { Input };
