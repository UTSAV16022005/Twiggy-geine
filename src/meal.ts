export function indiaMeal(date = new Date()) {
  const hour = new Date(date.getTime() + 330 * 60000).getUTCHours();
  if (hour >= 5 && hour < 11) return "breakfast";
  if (hour >= 11 && hour < 16) return "lunch";
  if (hour >= 19 && hour < 23) return "dinner";
  return "snack";
}
export const mealChoices = {
  breakfast: ["South Indian", "Healthy"],
  lunch: ["North Indian", "Biryani", "Healthy"],
  snack: ["Street Food", "Desserts"],
  dinner: ["Biryani", "North Indian", "Chinese", "Seafood"],
};
