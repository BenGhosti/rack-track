<script lang="ts">
	import { ScanLine, X } from '@lucide/svelte';
	import { onMount } from 'svelte';
	import ScannerPanel from './ScannerPanel.svelte';

	let {
		open,
		onClose,
		onDetected
	}: { open: boolean; onClose: () => void; onDetected: (text: string) => void } = $props();

	onMount(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape' && open) onClose();
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});
</script>

{#if open}
	<div class="fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto p-4">
		<button
			type="button"
			class="fixed inset-0 bg-black/75 backdrop-blur-sm"
			aria-label="Close scanner"
			onclick={onClose}
		></button>
		<div
			class="card relative z-10 w-full max-w-lg p-4 sm:p-5"
			role="dialog"
			aria-modal="true"
			aria-label="Scan barcode or QR code"
		>
			<div class="mb-3 flex items-center justify-between gap-3">
				<div class="flex items-center gap-2">
					<ScanLine size={19} class="text-accent" aria-hidden="true" />
					<h2 class="section-title">Scan code</h2>
				</div>
				<button class="btn btn-ghost btn-icon" type="button" onclick={onClose} aria-label="Close scanner">
					<X size={18} aria-hidden="true" />
				</button>
			</div>
			<ScannerPanel {onDetected} />
		</div>
	</div>
{/if}
