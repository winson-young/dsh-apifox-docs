<?php

use App\Http\Controllers\PublicationController;
use App\Http\Controllers\ReportController;
use Illuminate\Support\Facades\Route;

Route::prefix('v1')->group(function () {
    Route::apiResource('publications', PublicationController::class);

    Route::prefix('reports')->group(function () {
        Route::get('overview', [ReportController::class, 'overview']);
        Route::get('lookup', [ReportController::class, 'lookup']);
        Route::match(['get', 'post'], 'status', [ReportController::class, 'status']);
    });
});

Route::get(config('app.fixture_route', 'runtime/overview'), [ReportController::class, 'overview']);
