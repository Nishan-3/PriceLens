BEGIN;

ALTER TABLE retailers
    DROP CONSTRAINT retailers_discovery_status_check,
    ADD CONSTRAINT retailers_discovery_status_check CHECK (
        discovery_status IN (
            'UNVERIFIED',
            'SHOPIFY_INDEXABLE',
            'ADAPTER_INDEXABLE',
            'BLOCKED',
            'NEEDS_NEW_ADAPTER',
            'UNREACHABLE_OR_ERROR'
        )
    );

COMMIT;
