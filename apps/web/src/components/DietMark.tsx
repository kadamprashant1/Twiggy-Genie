export function DietMark({ diet }: { diet: string }) {
  const isVeg = diet === "VEG" || diet === "JAIN" || diet === "VEGAN";
  const isEgg = diet === "EGGETARIAN";
  const label = diet === "VEGAN" ? "Vegan (vegetarian)" : isVeg ? "Vegetarian" : isEgg ? "Contains egg" : "Non-vegetarian";
  const color = isVeg ? "border-green" : isEgg ? "border-[#b26a00]" : "border-tomato";
  const dot = isVeg ? "bg-green" : isEgg ? "bg-[#b26a00]" : "bg-tomato";
  return (
    <span
      role="img"
      aria-label={label}
      className={`grid h-4 w-4 shrink-0 place-items-center rounded-[3px] border-2 bg-surface ${color}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
    </span>
  );
}
