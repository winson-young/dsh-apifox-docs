<?php

use think\facade\Route;

Route::group('v1', function () {
    Route::group('catalog', function () {
        Route::get('summary', 'Catalog/summary');
        Route::get('lookup', 'Catalog/lookup');
    });

    Route::resource('books', 'Book')->only(['index', 'save', 'read', 'update', 'delete']);
    Route::patch('books/:id', 'Book/patch');
});

Route::get(config('app.fixture_route', 'runtime/catalog'), 'Catalog/summary');
