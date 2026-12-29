export const STICKER_CATEGORIES = {
	all: "All",
	// v0.4.0
	// logos: "Logos",
	flags: "Flags",
	shapes: "Shapes",
};

export function isStickerCategory(
	value: string,
): value is keyof typeof STICKER_CATEGORIES {
	return value in STICKER_CATEGORIES;
}
