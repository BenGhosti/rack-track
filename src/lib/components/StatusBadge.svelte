<script lang="ts">
	import { STATUS_LABELS, type ItemStatus } from '$lib/constants';

	let { status }: { status: ItemStatus } = $props();
</script>

<span class="badge badge-{status}">{STATUS_LABELS[status]}</span>
