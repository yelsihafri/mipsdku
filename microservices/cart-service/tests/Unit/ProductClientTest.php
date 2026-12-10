<?php

namespace Tests\Unit;

use App\Exceptions\ProductServiceUnavailable;
use App\Services\ProductClient;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class ProductClientTest extends TestCase
{
    public function test_returns_true_when_product_exists(): void
    {
        Http::fake([
            'http://localhost:3000/products/1' => Http::response(['data' => ['id' => 1]], 200),
        ]);

        $client = new ProductClient();
        $this->assertTrue($client->exists(1));
        Http::assertSentCount(1);
    }

    public function test_returns_false_when_product_not_found_without_retrying(): void
    {
        Http::fake([
            'http://localhost:3000/products/999' => Http::response(['message' => 'Not found'], 404),
        ]);

        $client = new ProductClient();
        $this->assertFalse($client->exists(999));
        Http::assertSentCount(1);
    }

    public function test_retries_on_503_and_succeeds(): void
    {
        Http::fake([
            'http://localhost:3000/products/1' => Http::sequence()
                ->push(['message' => 'Unavailable'], 503)
                ->push(['data' => ['id' => 1]], 200),
        ]);

        $client = new ProductClient();
        $this->assertTrue($client->exists(1));
        Http::assertSentCount(2);
    }

    public function test_does_not_retry_on_500_and_throws_unavailable(): void
    {
        Http::fake([
            'http://localhost:3000/products/1' => Http::response(['message' => 'Server error'], 500),
        ]);

        $client = new ProductClient();

        try {
            $client->exists(1);
            $this->fail('Expected ProductServiceUnavailable');
        } catch (ProductServiceUnavailable $e) {
            $this->assertStringContainsString('500', $e->getMessage());
            Http::assertSentCount(1);
        }
    }
}
