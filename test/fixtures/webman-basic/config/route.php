<?php

use app\controller\AssetController;
use app\controller\FleetController;
use Webman\Route;

Route::disableDefaultRoute();

Route::group('/v2', function () {
    Route::get('/assets', [AssetController::class, 'index']);
    Route::post('/assets', [AssetController::class, 'store']);
    Route::get('/assets/{id:\d+}', [AssetController::class, 'show']);
    Route::add(['PUT', 'PATCH'], '/assets/{id:\d+}', [AssetController::class, 'update']);
    Route::delete('/assets/{id:\d+}', [AssetController::class, 'destroy']);

    Route::group('/fleet', function () {
        Route::get('/status', [FleetController::class, 'status']);
        Route::post('/metadata', [FleetController::class, 'metadata']);
    });
});

Route::get(getenv('FIXTURE_FLEET_ROUTE') ?: '/runtime/fleet', [FleetController::class, 'status']);
