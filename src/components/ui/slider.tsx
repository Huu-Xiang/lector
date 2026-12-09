'use client';

import { Slider as SliderPrimitive } from '@base-ui/react/slider';

export function Slider({
  label,
  valueText,
  ...props
}: SliderPrimitive.Root.Props<number> & { label: string; valueText: string }) {
  return (
    <SliderPrimitive.Root {...props}>
      <SliderPrimitive.Control className="flex h-11 w-full touch-none items-center px-3 select-none">
        <SliderPrimitive.Track className="relative h-1.5 w-full rounded-full bg-border">
          <SliderPrimitive.Indicator className="rounded-full bg-primary" />
          <SliderPrimitive.Thumb
            getAriaLabel={() => label}
            getAriaValueText={() => valueText}
            className="size-6 rounded-full border-2 border-primary bg-card shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          />
        </SliderPrimitive.Track>
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  );
}
