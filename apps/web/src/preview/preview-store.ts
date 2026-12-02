import { create } from "zustand";
import { persist } from "zustand/middleware";

type PreviewOverlaysState = Record<string, boolean>;

interface PreviewState {
	overlays: PreviewOverlaysState;
	setOverlayVisibility: ({
		overlayId,
		isVisible,
	}: {
		overlayId: string;
		isVisible: boolean;
	}) => void;
	toggleOverlayVisibility: ({ overlayId }: { overlayId: string }) => void;
}

const DEFAULT_PREVIEW_OVERLAYS: PreviewOverlaysState = {};

export const usePreviewStore = create<PreviewState>()(
	persist(
		(set) => ({
			overlays: DEFAULT_PREVIEW_OVERLAYS,
			setOverlayVisibility: ({ overlayId, isVisible }) => {
				set((state) => ({
					overlays: {
						...state.overlays,
						[overlayId]: isVisible,
					},
				}));
			},
			toggleOverlayVisibility: ({ overlayId }) => {
				set((state) => ({
					overlays: {
						...state.overlays,
						[overlayId]: !state.overlays[overlayId],
					},
				}));
			},
		}),
		{
			name: "preview-settings",
			// Settings saved with the guides keep activeGuide and gridConfig until
			// the next write leaves them out: nothing reads them.
			version: 6,
			migrate: () => ({ overlays: DEFAULT_PREVIEW_OVERLAYS }),
			partialize: (state) => ({
				overlays: state.overlays,
			}),
		},
	),
);
