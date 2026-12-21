<?php

namespace app\controller;

use Respect\Validation\Validator as v;
use support\Request;

class VehicleKeyController
{
    public function list(Request $request)
    {
        $input = v::input($request->get(), [
            'page' => v::intVal()->positive(),
            'page_size' => v::intVal()->between(1, 100),
            'ecu_pn' => v::optional(v::stringType()),
            'vin' => v::optional(v::stringType()),
            'key_pn' => v::optional(v::stringType()),
            'key_type' => v::optional(v::stringType()),
            'key_software_id' => v::optional(v::stringType()),
            'remote_button_functions' => v::optional(v::stringType()),
            'status' => v::optional(v::stringType()),
        ]);
        return json(['total' => 1]);
    }
}
