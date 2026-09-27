import {
  alertActionClasses,
  alertDescriptionClasses,
  alertTitleClasses,
  alertVariants,
} from "@ofrecord/ui/classes/alert";
import type { VariantProps } from "class-variance-authority";
import { cn } from "cn";
import type * as React from "react";

function Alert({
  className,
  variant,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      role="alert"
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="alert-title" className={cn(alertTitleClasses, className)} {...props} />;
}

function AlertDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(alertDescriptionClasses, className)}
      {...props}
    />
  );
}

function AlertAction({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="alert-action" className={cn(alertActionClasses, className)} {...props} />;
}

export { Alert, AlertAction, AlertDescription, AlertTitle };
