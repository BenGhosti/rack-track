<script lang="ts">
	import { ArrowLeft, Printer } from '@lucide/svelte';
	import { formatItemId } from '$lib/scan-utils';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const offsets = Array.from({ length: 24 }, (_, index) => index);
</script>

<svelte:head>
	<title>Print labels · RackTrack</title>
</svelte:head>

<div class="space-y-5">
	<div class="no-print">
		<a href="/items" class="mb-3 inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-fg">
			<ArrowLeft size={15} aria-hidden="true" /> Back to inventory
		</a>
		<div class="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
			<div>
				<p class="mono text-xs font-semibold uppercase tracking-[0.2em] text-accent">Labels</p>
				<h1 class="page-title mt-1">Print QR labels</h1>
				<p class="page-subtitle mt-1">
					{data.labelCount} {data.labelCount === 1 ? 'label' : 'labels'} · A4 · 3 × 8 labels per page
					({data.sheets.length} {data.sheets.length === 1 ? 'page' : 'pages'}). The QR code opens the
					item after sign-in.
				</p>
			</div>
			<div class="flex flex-wrap items-end gap-2">
				<form method="GET" action="/labels/print" class="flex items-end gap-2">
					{#each data.selectedIds as id}
						<input type="hidden" name="ids" value={id} />
					{/each}
					<div>
						<label class="label" for="label-offset">Skip labels on first page</label>
						<select
							id="label-offset"
							name="offset"
							class="select input-sm w-28"
							value={data.offset}
							onchange={(event) => event.currentTarget.form?.requestSubmit()}
						>
							{#each offsets as offset}
								<option value={offset}>{offset}</option>
							{/each}
						</select>
					</div>
					<button class="btn btn-secondary btn-sm" type="submit">Apply</button>
				</form>
				{#if data.labelCount > 0}
					<button class="btn btn-primary" type="button" onclick={() => window.print()}>
						<Printer size={16} aria-hidden="true" /> Print
					</button>
				{/if}
			</div>
		</div>
		<p class="mt-3 text-xs text-faint">
			Use 63.5 × 33.9 mm labels or plain A4 paper. In the print dialog, keep margins at “None” and
			scale at 100%.
		</p>
	</div>

	{#if data.labelCount === 0}
		<div class="card no-print flex flex-col items-center px-6 py-14 text-center">
			<div class="flex h-14 w-14 items-center justify-center rounded-2xl bg-surface-2 text-accent">
				<Printer size={26} aria-hidden="true" />
			</div>
			<h2 class="font-display mt-4 text-lg font-semibold">No items selected</h2>
			<p class="mt-1 max-w-md text-sm text-muted">
				Go to the inventory list, tick the items you want to label, then choose “Print labels for
				selected”. Or use “Print label” on an item's detail page.
			</p>
			<a href="/items" class="btn btn-primary mt-5">Open inventory</a>
		</div>
	{:else}
		<div class="labels-scroll">
			{#each data.sheets as sheet, sheetIndex (sheetIndex)}
				<div class="label-sheet" aria-label={`Label sheet ${sheetIndex + 1}`}>
					{#each sheet as cell, cellIndex (cellIndex)}
						<div class="label-cell {cell ? '' : 'label-cell-empty'}">
							{#if cell}
								<img class="label-qr" src={cell.qrDataUrl} alt={`QR code for ${cell.name}`} />
								<div class="label-text">
									<div class="label-name">{cell.name}</div>
									<div class="label-id">{formatItemId(cell.id)}</div>
								</div>
							{/if}
						</div>
					{/each}
				</div>
			{/each}
		</div>
	{/if}
</div>

<style>
	.labels-scroll {
		overflow-x: auto;
		padding: 1rem;
		border-radius: 1rem;
		background: #1a2330;
		border: 1px solid var(--line);
	}

	.label-sheet {
		display: grid;
		grid-template-columns: repeat(3, 63.5mm);
		grid-auto-rows: 33.9mm;
		width: 210mm;
		padding: 12mm 9.75mm 13.8mm;
		margin: 0 auto 1.25rem;
		background: #ffffff;
		color: #000000;
		box-shadow: 0 14px 36px rgba(0, 0, 0, 0.35);
		box-sizing: border-box;
	}

	.label-sheet:last-child {
		margin-bottom: 0;
	}

	.label-cell {
		display: flex;
		align-items: center;
		gap: 2mm;
		padding: 1mm 2.5mm;
		overflow: hidden;
		box-sizing: border-box;
		outline: 1px dashed rgba(0, 0, 0, 0.16);
		outline-offset: -1px;
	}

	.label-cell-empty {
		outline-color: rgba(0, 0, 0, 0.07);
	}

	.label-qr {
		width: 25mm;
		height: 25mm;
		flex-shrink: 0;
		image-rendering: pixelated;
	}

	.label-text {
		min-width: 0;
		flex: 1;
	}

	.label-name {
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		font-family: var(--font-sans);
		font-size: 9.5pt;
		font-weight: 700;
		line-height: 1.2;
		overflow-wrap: anywhere;
	}

	.label-id {
		margin-top: 1.2mm;
		font-family: var(--font-mono);
		font-size: 7pt;
		letter-spacing: 0.02em;
		color: #1f2937;
	}

	@media print {
		:global(body) {
			background: #ffffff !important;
			background-image: none !important;
			min-height: 0;
			-webkit-print-color-adjust: exact;
			print-color-adjust: exact;
		}

		:global(.app-shell) {
			padding-left: 0 !important;
		}

		:global(main) {
			padding: 0 !important;
			margin: 0 !important;
			max-width: none !important;
		}

		.no-print {
			display: none !important;
		}

		.labels-scroll {
			overflow: visible;
			padding: 0;
			margin: 0;
			border: none;
			border-radius: 0;
			background: transparent;
		}

		.label-sheet {
			margin: 0;
			box-shadow: none;
			break-after: page;
			page-break-after: always;
		}

		.label-sheet:last-child {
			break-after: auto;
			page-break-after: auto;
		}

		.label-cell {
			outline: none;
		}
	}

	@page {
		size: A4 portrait;
		margin: 0;
	}
</style>
