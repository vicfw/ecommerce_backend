INSERT INTO "import_sources" (
	"key",
	"name",
	"base_url",
	"enabled",
	"markup_toman",
	"currency_unit",
	"config"
)
VALUES (
	'zooclick',
	'Zooclick',
	'https://zooclick.ir/wp-json/wc/store/v1',
	true,
	30000,
	'toman',
	'{"priceStockCron":"0 8,20 * * *","excludeBackorders":true}'::jsonb
)
ON CONFLICT ("key") DO NOTHING;
