<?php

use Webman\Route;
use app\controller\VehicleKeyController;
use app\controller\VehicleConfigController;
use app\controller\LogController;

Route::disableDefaultRoute();
Route::get('/apps/vehiclekey/list', [VehicleKeyController::class, 'list']);
Route::get('/apps/vehicleconfig/list', [VehicleConfigController::class, 'list']);
Route::get('/apps/vehicleconfig/export', [VehicleConfigController::class, 'export']);
Route::get('/apps/log/tirepressureactivationprogramrecordlist', [LogController::class, 'tirePressureActivationProgramRecordList']);
Route::get('/apps/log/exporttirepressureactivationprogramrecord', [LogController::class, 'exportTirePressureActivationProgramRecord']);
