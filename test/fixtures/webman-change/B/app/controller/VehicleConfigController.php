<?php

namespace app\controller;

use Respect\Validation\Validator as v;
use support\Request;

class VehicleConfigController
{
    public function list(Request $request)
    {
        $input = v::input($request->get(), [
            'page' => v::intVal()->positive(),
            'page_size' => v::intVal()->between(1, 100),
        ] + self::filterRules());
        return json(['total' => 1]);
    }

    public function export(Request $request)
    {
        $filters = v::input($request->get(), self::filterRules());
        return VehicleConfigService::export($filters);
    }

    private static function filterRules(): array
    {
        return [
            'model' => v::optional(v::stringType()),
            'start_time' => v::optional(v::stringType()),
            'end_time' => v::optional(v::stringType()),
        ];
    }
}
