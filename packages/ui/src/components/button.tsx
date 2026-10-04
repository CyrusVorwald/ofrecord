import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { buttonVariants } from "@ofrecord/ui/classes/button";
import type { VariantProps } from "class-variance-authority";
import { cn } from "cn";

function Button({
  className,
  variant = "default",
  size = "default",
  touch,
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, touch, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
